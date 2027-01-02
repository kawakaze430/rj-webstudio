import { useState } from "react";
import { useLoaderData } from "@remix-run/react";
import { z } from "zod";
import { workspaceUrl } from "~/services/r05-access";
import { r05Endpoints } from "~/r05-endpoints";
import type { loadR05Dashboard } from "~/services/r05-dashboard.server";

export { loadR05Dashboard as loader } from "~/services/r05-dashboard.server";

const metric = z.object({ percentiles: z.object({ p75: z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/)]).transform(Number) }) });
const report = z.object({
  record: z.object({
    key: z.object({ url: z.string().url() }),
    metrics: z.object({
      largest_contentful_paint: metric,
      cumulative_layout_shift: metric,
      interaction_to_next_paint: metric,
      experimental_time_to_first_byte: metric,
    }),
  }),
});
type Decision = { grade: string; recommendations: string[]; score: number };

export default function Vitals() {
  const { workspaceId, available } = useLoaderData<typeof loadR05Dashboard>();
  if (!available.includes("R05-F06")) return <p>Core Web Vitals is unavailable in this workspace.</p>;
  return <Review key={workspaceId} workspace={workspaceId} />;
}

function Review({workspace}: {workspace: string}) {
  const [plan,setPlan] = useState<Decision>();
  const [source,setSource] = useState("");
  const [edited,setEdited] = useState("");
  const [file,setFile] = useState<File>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("Choose a URL-level Chrome UX Report with four p75 measurements.");
  const [revision,setRevision] = useState("");
  const [key,setKey] = useState("");

  async function analyze() {
    if (!file || file.size > 2000000) { setMessage("Choose a report under 2 MB."); return; }
    setBusy(true);
    setPlan(undefined);
    setEdited("");
    setMessage("Analyzing field data…");
    const identity = key || crypto.randomUUID();
    setKey(identity);
    try {
      const {record} = report.parse(JSON.parse(await file.text()));
      const m = record.metrics;
      const path = new URL(record.key.url).pathname;
      const res = await fetch(workspaceUrl(r05Endpoints[5].endpoint,workspace),{
        method:"POST", headers:{"content-type":"application/json","idempotency-key":identity},
        body: JSON.stringify({schemaVersion:1, routePath:path,
          lcpMs:m.largest_contentful_paint.percentiles.p75,
          clsScore:m.cumulative_layout_shift.percentiles.p75,
          inpMs:m.interaction_to_next_paint.percentiles.p75,
          ttfbMs:m.experimental_time_to_first_byte.percentiles.p75}),
      });
      if (!res.ok) {
        setMessage(res.status === 403 ? "Workspace edit permission required." :
          res.status === 409 ? "This request conflicts with an earlier save. Reopen the report." : "Could not save. Check measurements and retry.");
        return;
      }
      const result = await res.json();
      if (!result.record) { setMessage("Already saved. Open the batch dashboard to review this report."); return; }
      setPlan(result.plan);
      setRevision(result.record.id);
      setMessage(path+" · v"+result.record.version+(result.record.degraded ? " · degraded" : " · saved"));
    } catch {
      setMessage("Unable to analyze. Check the CrUX JSON and connection, then retry.");
    } finally { setBusy(false); }
  }

  function optimize() {
    const template = document.createElement("template");
    template.innerHTML = source;
    const hero = template.content.querySelector("img");
    if (!hero) { setMessage("The HTML has no hero image."); return; }
    hero.setAttribute("fetchpriority","high");
    hero.setAttribute("loading","eager");
    setEdited(template.innerHTML);
  }

  return <main style={{padding:24,maxWidth:840,margin:"auto"}}>
    <a href={workspaceUrl("/dashboard/r05-batch-2",workspace)}>All measurement records</a>
    <h1>Core Web Vitals</h1>
    <label>Chrome UX Report JSON <input type="file" accept=".json" disabled={busy} onChange={e=>{
      setFile(e.target.files?.[0]); setKey(""); setPlan(undefined); setRevision(""); setEdited("");
    }}/></label>
    <button type="button" disabled={busy || !file} onClick={analyze}>Analyze and save</button>
    <p role="status">{message}</p>
    {plan && <section>
      <h2>{plan.grade} · {plan.score}/100</h2>
      <ul>{plan.recommendations.map(item=><li key={item}>{item}</li>)}</ul>
      {plan.recommendations.some(item=>item.includes("fetchpriority")) && <>
        <label>Publish preview HTML
          <textarea rows={6} style={{width:"100%"}} value={source} onChange={e=>{setSource(e.target.value);setEdited("");}}/>
        </label>
        <p>Prioritize the first image by setting fetchpriority to high and loading to eager. Review the markup before publishing.</p>
        <button type="button" disabled={!source} onClick={optimize}>Apply to preview</button>
        {edited && <>
          <button type="button" onClick={()=>setEdited("")}>Undo</button>
          <label>Proposed HTML for {revision}<textarea readOnly rows={6} style={{width:"100%"}} value={edited}/></label>
        </>}
      </>}
    </section>}
  </main>;
}
