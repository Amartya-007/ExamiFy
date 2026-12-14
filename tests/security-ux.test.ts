import assert from "node:assert/strict";
import test from "node:test";
import { endpoint } from "../lib/http";
import { profileSchema } from "../lib/settings";
import { POST as auth } from "../app/api/auth/[action]/route";
import nextHeaders from "next/headers";
import {proxy} from "../proxy";
import {NextRequest} from "next/server";

const origin="https://app.test";
test("proxy marks private and preview routes noindex with public canonical links only",async()=>{
  process.env.APP_URL=origin;
  process.env.NEXT_PUBLIC_SITE_URL=origin;
  const check=(path:string)=>proxy(new NextRequest(origin+path));
  for(const path of ["/sign-in","/auth/callback","/account-restricted","/admin","/api/profile","/interview/private","/dashboard","/settings","/billing/receipts/id"]){
    const headers=(await check(path)).headers;
    assert.match(headers.get("x-robots-tag")??"",/noindex/);
    assert.equal(headers.has("link"),false);
  }
  const headers=(await check("/privacy?source=test")).headers;
  assert.equal(headers.get("link"),'<https://app.test/privacy>; rel="canonical"');
  const prev=process.env.VERCEL_ENV;
  process.env.VERCEL_ENV="preview";
  try{assert.match((await check("/")).headers.get("x-robots-tag")??"",/noindex/);}
  finally{if(prev)process.env.VERCEL_ENV=prev;else delete process.env.VERCEL_ENV;}
});

test("metrics drop private pages, query strings and revocation before sending",async()=>{
  const {publicVital}=await import("../lib/public-pages");
  const event={type:"vital" as const,url:origin+"/?secret=test#token"};
  assert.equal(publicVital(event,origin+"/",false),null);
  assert.deepEqual(publicVital(event,origin+"/",true),{type:"vital",url:origin+"/"});
  assert.equal(publicVital(event,origin+"/dashboard",true),null);
  assert.equal(publicVital({...event,url:origin+"/sign-in"},origin+"/",true),null);
});
test("cookie writes require the configured origin and never advertise credentialed CORS", async () => {
  process.env.APP_URL=origin;
  for(const source of ["","null","https://other.test",origin]){
    let called=false;
    const headers=new Headers({cookie:"sb-db-auth-token=placeholder"});
    if(source) headers.set("Origin",source);
    const res=await endpoint(new Request(origin+"/api/profile",{method:"PATCH",headers}), async()=>{called=true;return {ok:true}});
    assert.equal(res.status,source===origin?200:403);
    assert.equal(called,source===origin);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"),null);
  }
});

test("bounded JSON rejects oversized, malformed or non-object payloads before auth calls",async t=>{
  process.env.APP_URL=origin;
  process.env.NEXT_PUBLIC_SUPABASE_URL="https://db.test";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="fixture";
  t.mock.method(nextHeaders,"cookies",async()=>({getAll:()=>[]}));
  const upstream=t.mock.method(globalThis,"fetch",async()=>Response.json({}));
  const post=(body:string,length?:string)=>auth(new Request(origin+"/api/auth/signup",{method:"POST",headers:{"content-type":"application/json",...(length?{"content-length":length}:{})},body}),{params:Promise.resolve({action:"signup"})});
  for(const size of [262143,262144,262145]){
    const body="{}".padEnd(size);
    for(const length of [undefined,"2"])assert.equal((await post(body,length)).status,size>262144?413:400);
  }
  assert.equal((await post("{}","262145")).status,413);
  for(const body of ["{","null","[]"])assert.equal((await post(body)).status,400);
  assert.equal(upstream.mock.calls.length,0);
});

test("profile avatar validates type and contents without fetching remote photos",()=>{
  for (const avatarUrl of ["http://example.test/photo","https://x:y@example.test/test","data:image/jpeg;base64,QUJD","data:image/webp;base64,QUJD","data:image/png;base64,QUJD","data:image/svg+xml;base64,QUJD"])
    assert.equal(profileSchema.safeParse({avatarUrl}).success,false);
  for (const avatarUrl of [null,"https://example.test/photo","data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5kAAAAASUVORK5CYII="])
    assert.equal(profileSchema.safeParse({avatarUrl}).success,true);
});
