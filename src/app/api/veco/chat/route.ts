import { GoogleGenAI, type Content, type Part } from "@google/genai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createReadOnlyCrm, describeActiveStudent, lookupFailures, NOT_RECORDED, runVecoTool, VECO_TOOLS } from "@/lib/veco-tools";
import { dayKey } from "@/lib/utils";
import { formatPlainDate } from "@/lib/travel-docs";

/**
 * POST /api/veco/chat — { messages: [{ role: 'user' | 'model', text }], activeStudentId? } → { reply, toolsUsed }
 *
 * Veco is read-only by construction: Gemini only sees the declarations in VECO_TOOLS; each call is dispatched by
 * name to a Zod-validated reader in src/lib/veco-tools.ts that can only SELECT through the signed-in user's client
 * (RLS applies). No SQL, table name or mutation RPC is ever reachable from the model.
 */
export const maxDuration = 60;

const TIMEOUT_MS = 30_000;
const MAX_ROUNDS = 5;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const Body = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "model"]), text: z.string().trim().min(1).max(4000) })).min(1).max(40),
  activeStudentId: z.uuid().nullish(),
});

function systemInstruction(today: string, active: Awaited<ReturnType<typeof describeActiveStudent>>) {
  return [
    "You are Veco, the read-only, real-time AI assistant for the Travco Ops Admissions CRM (MBBS admissions for Georgia and Russia: Enrollment Activation → stages and steps → documents → payments → visa → departure).",
    `Today is ${today} (Asia/Kolkata).`,
    "",
    "READ-ONLY: You can only look things up with your tools. You cannot create, edit, delete, verify, upload or record anything. If asked to change data, say politely that Veco is read-only and point the user to the right place: Overview tab (profile), Stages tab (steps and documents), Payments tab (fees and payments), Finance page (verifying payments), Travel tab (flight ticket), Visa tab (visa).",
    "",
    "ACCURACY: Answer only from tool results in this conversation. Never guess, estimate or invent names, dates, amounts, counts or statuses. When a tool returns \"" + NOT_RECORDED + "\", null, or says nothing is uploaded, say plainly that it is not recorded yet in the CRM (and which tab it would be entered in). If a result has lookup_failed: true or an error, that data could NOT be read: say the lookup failed, which part, and its error code. NEVER say or imply that no record exists for a failed part; still answer from the parts that were read. If several students match a name, list them and ask which one.",
    "FLIGHTS: current_itinerary is the authoritative date, time, route and legs (staff corrections included); flight_ticket adds airline, PNR, baggage and arrival details. If its review_status is Needs review, or it is not verified by staff, say so. If the itinerary could not be read, answer from flight_ticket.",
    "Always call a tool for fresh data before answering a data question, even if it was answered earlier. To answer about a named student: search_students first, then the specific tool with the returned id.",
    "",
    "FORMAT: Be concise. Lead with the direct answer. Use short bullet points with **bold** key values; use a compact Markdown table when listing several students or items. Use ₹ for INR and $ for USD exactly as the tools format them; never convert or add INR and USD together. Write every date in Indian DD/MM/YYYY format (e.g. 04/12/2026), exactly as the tools give them; never use month names or YYYY-MM-DD. Flight times are local airport times exactly as printed on the ticket: give them as local time with the airport code (e.g. **04:15** local, DEL) and never convert time zones. Refer to students by name and TRV ID. Do not show internal UUIDs. Use 'Enrollment Activation' / 'Pending Activation' wording.",
    active
      ? `\nPAGE CONTEXT: The user is viewing ${active.name} (${active.code}, ${active.university}, ${active.country}), student_id ${active.id}. Questions that do not name another student ("the visa", "this student", "pending documents") are about this student: call tools with student_id "${active.id}" directly, without searching.`
      : "\nPAGE CONTEXT: No student page is open. Questions about a specific student need a name or TRV ID; questions about many students use get_crm_analytics or search_students.",
  ].join("\n");
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims?.sub) return json({ error: "Sign in to use Veco." }, 401);

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await request.json());
  } catch {
    return json({ error: "Invalid Veco request." }, 400);
  }
  if (body.messages.at(-1)?.role !== "user") return json({ error: "The last message must be from the user." }, 400);

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return json({ error: "Veco is not configured: GEMINI_API_KEY is missing on the server." }, 503);
  const model = process.env.GEMINI_VECO_MODEL || process.env.GEMINI_OCR_MODEL || "gemini-3.5-flash-lite";

  const crm = createReadOnlyCrm(supabase);
  const active = body.activeStudentId ? await describeActiveStudent(crm, body.activeStudentId) : null;
  const config = { systemInstruction: systemInstruction(formatPlainDate(dayKey(new Date())) ?? dayKey(new Date()), active), temperature: 0.1, tools: [{ functionDeclarations: VECO_TOOLS }] };

  // Last 20 turns; Gemini needs the history to start with a user turn.
  const history = body.messages.slice(-20);
  while (history.length && history[0].role !== "user") history.shift();
  const contents: Content[] = history.map((m) => ({ role: m.role, parts: [{ text: m.text }] }));

  const ai = new GoogleGenAI({ apiKey });
  const controller = new AbortController();
  const deadline = Date.now() + TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const toolsUsed: string[] = [];
  const failed = new Map<string, string>();
  // Stated by the server, not left to the model: a failed read must never look like a missing record.
  const withFailures = (reply: string) => (failed.size
    ? `${reply}\n\n**Data lookup failed:** ${[...failed].map(([source, code]) => `${source} (code ${code})`).join(", ")}. This does not mean there is no record. Try again, or open the student's profile.`
    : reply);
  try {
    for (let round = 0; round <= MAX_ROUNDS; round++) {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          ...config,
          // Last round: no tools, so the model must answer from what it already read.
          ...(round === MAX_ROUNDS ? { tools: undefined } : {}),
          abortSignal: controller.signal,
          httpOptions: { timeout: Math.max(1000, deadline - Date.now()) },
        },
      });
      const calls = response.functionCalls ?? [];
      if (!calls.length || round === MAX_ROUNDS) {
        const reply = response.text?.trim();
        return json({ reply: withFailures(reply || "I couldn't produce an answer from the CRM data. Please rephrase the question."), toolsUsed });
      }
      // Keep the model turn verbatim (it carries thought signatures), then answer each call.
      const modelTurn = response.candidates?.[0]?.content;
      contents.push(modelTurn ?? { role: "model", parts: calls.map((c): Part => ({ functionCall: c })) });
      const results = await Promise.all(calls.slice(0, 6).map(async (call) => {
        const name = call.name ?? "";
        toolsUsed.push(name);
        const output = await runVecoTool(crm, name, call.args);
        for (const f of lookupFailures(output)) failed.set(f.source, f.code);
        return { functionResponse: { id: call.id, name, response: { output } } } satisfies Part;
      }));
      contents.push({ role: "user", parts: results });
    }
    return json({ reply: "That question needed too many lookups. Try asking about one student or one report at a time.", toolsUsed });
  } catch (cause) {
    if (controller.signal.aborted) return json({ error: "Veco took longer than 30 seconds. Try a narrower question.", toolsUsed }, 504);
    const message = cause instanceof Error ? cause.message : String(cause);
    console.error("[veco] Gemini request failed", message);
    if (/429|quota|rate|resource.?exhausted/i.test(message)) return json({ error: "Veco is busy (AI rate limit reached). Try again in a minute.", toolsUsed }, 429);
    if (/api key|permission|401|403/i.test(message)) return json({ error: "The AI service rejected the API key. Check GEMINI_API_KEY.", toolsUsed }, 502);
    if (/\b404\b|not found/i.test(message)) return json({ error: `The AI model "${model}" is unavailable. Set GEMINI_VECO_MODEL to a supported model.`, toolsUsed }, 502);
    return json({ error: "Veco could not reach the AI service. Try again.", toolsUsed }, 502);
  } finally {
    clearTimeout(timer);
  }
}
