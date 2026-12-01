const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export async function ensureCrawlCoordinator(binding,{tenantId,taskId,input}={}) {
  if(!binding||typeof binding.idFromName!=="function"||typeof binding.get!=="function") throw Object.assign(new Error("Crawl coordinator binding is unavailable."),{code:"CRAWL_COORDINATOR_UNAVAILABLE"});
  if(typeof tenantId!=="string"||!tenantId||!TASK_ID_PATTERN.test(taskId||"")||!input||input.operation!=="crawl") throw Object.assign(new Error("Crawl coordinator input is invalid."),{code:"INVALID_TASK"});
  const stub=binding.get(binding.idFromName("crawl-v1-"+taskId));
  if(!stub||typeof stub.fetch!=="function") throw Object.assign(new Error("Crawl coordinator returned an invalid stub."),{code:"CRAWL_COORDINATOR_UNAVAILABLE"});
  const response=await stub.fetch(new Request("https://crawl.internal/start",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({tenantId,taskId,input})}));
  if(!response?.ok) throw Object.assign(new Error("Crawl coordinator could not accept the task."),{code:"CRAWL_COORDINATOR_START_FAILED"});
  return response.json();
}
export async function readCrawlCoordinator(binding,{tenantId,taskId,endpoint="status",cursor,limit}={}) {
  if(!binding||typeof binding.idFromName!=="function"||typeof binding.get!=="function"||typeof tenantId!=="string"||!tenantId||!TASK_ID_PATTERN.test(taskId||"")||!["status","pages"].includes(endpoint)) return null;
  const stub=binding.get(binding.idFromName("crawl-v1-"+taskId));
  if(!stub||typeof stub.fetch!=="function") return null;
  const params=new URLSearchParams({tenantId});
  if(endpoint==="pages"){if(cursor!==undefined&&cursor!==null)params.set("cursor",String(cursor));if(limit!==undefined&&limit!==null)params.set("limit",String(limit));}
  const response=await stub.fetch(new Request("https://crawl.internal/"+endpoint+"?"+params.toString()));
  return response?.ok?response.json():null;
}
