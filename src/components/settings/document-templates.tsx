"use client";

import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, Folder } from "lucide-react";
import { toast } from "sonner";
import { reorderTemplate, saveDmsTemplate } from "@/app/actions/dms";
import { categories, conditions, DMS_LAYOUTS, isStepLayout, type Category, type DmsLayout, type ItemTemplate, type StageTemplate } from "@/lib/dms";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";

type Edit = {kind:"stage";row?:StageTemplate} | {kind:"item";row?:ItemTemplate;parent?:string};
function Move({kind,id,label}:{kind:"stage"|"item";id:string;label:string}) {
  const [pending,start]=useTransition();
  return <span className="inline-flex text-ink-3 sm:gap-1 sm:text-inherit">{([-1,1] as const).map(direction=>{
    const Icon=direction===1?ArrowDown:ArrowUp;
    return <button key={direction} type="button" disabled={pending} className="grid size-9 place-items-center rounded hover:bg-indigo-50 sm:size-auto sm:p-1" aria-label={`Move ${label} ${direction===1?"down":"up"}`} onClick={()=>start(async ()=>{
      const err=await reorderTemplate(kind,id,direction);
      if(err) toast.error(err);
    })}><Icon size={15}/></button>;
  })}</span>;
}
function TemplateForm({edit,stages,items,stageId,category,layout,close}:{edit:Edit;stages:StageTemplate[];items:ItemTemplate[];stageId:string;category:Category;layout:DmsLayout;close:()=>void}) {
  const georgia=isStepLayout(layout);
  const item=edit.kind==="item"?edit.row:undefined;
  const stage=edit.kind==="stage"?edit.row:undefined;
  const [destination,setDestination]=useState(item?.stage_template_id ?? stageId);
  const [tab,setTab]=useState<Category>(item?.tab_category ?? category);
  const [folder,setFolder]=useState(item?.is_folder ?? false);
  const [parent,setParent]=useState(item?.parent_template_id ?? (edit.kind==="item"?edit.parent:"") ?? "");
  const [pending,start]=useTransition();
  return <Modal open onClose={close} title={`${edit.row?"Edit":"Add"} ${edit.kind==="stage"?"stage":"checklist item"}`}>
    <form className="grid gap-4 text-sm max-sm:[&>label]:text-[13px] max-sm:[&>label>:is(input:not([type=checkbox]),select)]:mt-1.5" onSubmit={e=>{
      e.preventDefault();
      const f=new FormData(e.currentTarget);
      const number=stage?.stage_number ?? Math.max(0,...stages.map(s=>s.stage_number))+1;
      const common={is_active:f.has("active"),sort_order:edit.row?.sort_order ?? 1+Math.max(0,...(edit.kind==="stage"?stages:items).map(i=>i.sort_order))};
      const input=edit.kind==="stage"?{...common,stage_number:number,code:stage?.code ?? 'stage_'+number,short_name:f.get("short"),full_name:f.get("name")}:
        {...common,title:f.get("name"),stage_template_id:destination,tab_category:georgia?"student":tab,layout,parent_template_id:folder?null:parent || null,
          is_folder:folder,requires_upload:!folder && f.has("upload"),condition_rule:folder?"none":f.get("condition")};
      start(async()=>{
        const error=await saveDmsTemplate(edit.kind,edit.row?.id ?? null,input);
        if(error) toast.error(error); else {toast.success("Template saved");close();}
      });
    }}>
      <label>{edit.kind==="stage"?"Full stage name":"Item title"}<Input name="name" maxLength={160} required defaultValue={stage?.full_name ?? item?.title}/></label>
      {edit.kind==="stage"?<label>Short name<Input name="short" maxLength={160} required defaultValue={stage?.short_name}/></label>:<>
        <label>Stage<Select value={destination} onChange={e=>{setDestination(e.target.value);setParent("");}}>{stages.map(s=><option key={s.id} value={s.id}>{s.full_name}</option>)}</Select></label>
        {!georgia && <label>Tab<Select value={tab} onChange={e=>{setTab(e.target.value as Category);setParent("");}}>{Object.entries(categories).map(([k,v])=><option key={k} value={k}>{v}</option>)}</Select></label>}
        <label><input type="checkbox" checked={folder} onChange={e=>setFolder(e.target.checked)}/> Folder</label>
        {!folder && <>
          <label>Parent folder<Select value={parent} onChange={e=>setParent(e.target.value)}><option value="">Top level</option>{items.filter(i=>i.is_folder && i.layout===layout && i.stage_template_id===destination && (georgia || i.tab_category===tab) && i.id!==item?.id).map(i=><option key={i.id} value={i.id}>{i.title}</option>)}</Select></label>
          <label>Condition rule<Select name="condition" defaultValue={item?.condition_rule ?? "none"}>{Object.entries(conditions).map(([k,v])=><option key={k} value={k}>{v}</option>)}</Select></label>
          <label><input type="checkbox" name="upload" defaultChecked={item?.requires_upload ?? true}/> Requires document upload</label>
        </>}
      </>}
      <label><input type="checkbox" name="active" defaultChecked={edit.row?.is_active ?? true}/> Active for future enrollments</label>
      <Button disabled={pending} type="submit" className="max-sm:h-11">{pending?"Saving…":"Save template"}</Button>
    </form>
  </Modal>;
}
export function DocumentTemplates({stages,items}:{stages:StageTemplate[];items:ItemTemplate[]}) {
  const [selected,setSelected]=useState("");
  const [tab,setTab]=useState<Category>("student");
  // 031/032: step layouts (Georgia, Russia) use their own step templates (no Student / University / Travco Internal
  // split); other countries keep the legacy set.
  const [layout,setLayout]=useState<DmsLayout>("georgia_v2");
  const georgia=isStepLayout(layout);
  const [edit,setEdit]=useState<Edit|null>(null);
  const admissionStages = stages.filter(stage => stage.stage_number <= 6).sort((a, b) => a.stage_number - b.stage_number);
  const stage=admissionStages.find(s=>s.id===selected) ?? admissionStages[0];
  const rows=items.filter(i=>i.layout===layout && i.stage_template_id===stage?.id && (georgia ? true : i.tab_category===tab && (i.is_active || !((stage?.stage_number===6 && tab!=="university") || (stage?.stage_number===4 && i.title==="Affidavit")))));
  function row(i:ItemTemplate) {
    return <div key={i.id} className={`flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line-soft py-2 max-sm:gap-x-1 max-sm:last:border-0 ${i.parent_template_id?"ml-3 sm:ml-5":""}`}>
      {i.is_folder && <Folder size={16}/>}<span className="min-w-0 flex-1 break-words text-sm sm:min-w-32">{i.title}{!i.is_active && " · Inactive"}</span>
      <Move kind="item" id={i.id} label={i.title}/>{i.is_folder && <Button size="xs" variant="ghost" className="max-sm:order-last max-sm:h-9 max-sm:basis-full max-sm:justify-start max-sm:px-6 max-sm:text-accent" onClick={()=>setEdit({kind:"item",parent:i.id})}>Add sub-item</Button>}
      <Button size="xs" variant="secondary" className="max-sm:h-9" onClick={()=>setEdit({kind:"item",row:i})}>Edit</Button>
    </div>;
  }
  return <section className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
    <header><h2 className="font-semibold">Document Templates</h2><p className="mt-1 text-sm text-ink-3">Changes apply to future enrollments. Existing students keep their checklists, files and version history. Admission follows the numbered sequence.</p></header>
    <div className="flex flex-wrap items-center gap-2"><select aria-label="Checklist layout" className="min-w-0 max-w-full rounded-lg border border-line p-2 text-sm text-ellipsis max-sm:h-11 max-sm:flex-1 max-sm:basis-full max-sm:pr-7" value={layout} onChange={e=>setLayout(e.target.value as DmsLayout)}>
        {(Object.keys(DMS_LAYOUTS) as DmsLayout[]).map(k=><option key={k} value={k}>{DMS_LAYOUTS[k]}</option>)}</select>
      <select aria-label="Document stage" className="min-w-0 max-w-full rounded-lg border border-line p-2 text-sm text-ellipsis max-sm:h-11 max-sm:flex-1 max-sm:pr-7" value={stage?.id ?? ""} onChange={e=>setSelected(e.target.value)}>{admissionStages.map(s=><option key={s.id} value={s.id}>{s.stage_number} · {s.full_name}{s.is_active?"":" · Inactive"}</option>)}</select>
      {stage && <Button size="sm" variant="secondary" className="max-sm:h-11" onClick={()=>setEdit({kind:"stage",row:stage})}>Edit stage</Button>}
    </div>
    {stage && <><div className="flex flex-wrap items-center gap-2">{!georgia && Object.entries(categories).map(([k,v])=><button key={k} type="button" aria-pressed={tab===k} className={`rounded-md px-3 py-2.5 text-xs sm:py-2 ${tab===k?"bg-indigo-50 text-indigo-700":"text-ink-3"}`} onClick={()=>setTab(k as Category)}>{v}</button>)}
      <Button className="ml-auto max-sm:h-10 max-sm:w-full" size="sm" onClick={()=>setEdit({kind:"item"})}>Add item</Button></div>
      {rows.length?rows.filter(i=>!i.parent_template_id).flatMap(i=>[row(i),...rows.filter(c=>c.parent_template_id===i.id).map(row)]):<p className="py-5 text-center text-sm text-ink-3">No documents added yet</p>}</>}
    {edit && <TemplateForm edit={edit} stages={admissionStages} items={items} stageId={stage?.id ?? ""} category={tab} layout={edit.kind==="item" && edit.row ? edit.row.layout : layout} close={()=>setEdit(null)}/>}
  </section>;
}
