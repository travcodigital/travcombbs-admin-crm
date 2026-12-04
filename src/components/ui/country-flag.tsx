import { Globe2 } from "lucide-react";

/** Inline SVG flag (Georgia, Russia) with a globe fallback. */
export function CountryFlag({ code }: { code: string }) {
  const c = code.toUpperCase();
  if (c === "GE")
    return (
      <svg viewBox="0 0 30 20" className="size-full" aria-hidden>
        <rect width="30" height="20" fill="#fff" />
        <rect x="13" width="4" height="20" fill="#E8112D" />
        <rect y="8" width="30" height="4" fill="#E8112D" />
        {[[6.5, 4], [23.5, 4], [6.5, 16], [23.5, 16]].map(([x, y]) => (
          <g key={`${x}${y}`} fill="#E8112D">
            <rect x={x - 1} y={y - 3} width="2" height="6" />
            <rect x={x - 3} y={y - 1} width="6" height="2" />
          </g>
        ))}
      </svg>
    );
  if (c === "RU")
    return (
      <svg viewBox="0 0 30 20" className="size-full" aria-hidden>
        <rect width="30" height="20" fill="#fff" />
        <rect y="6.67" width="30" height="6.67" fill="#0039A6" />
        <rect y="13.33" width="30" height="6.67" fill="#D52B1E" />
      </svg>
    );
  return <Globe2 className="size-6 text-blue-600" aria-hidden />;
}
