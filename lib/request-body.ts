import { HttpError } from "./http";

const requestBytes = { json: 256 * 1024, voice: 4 * 1024 * 1024 };

// Signed webhooks use their own exact-byte reader. JSON handlers accept objects only.
export async function readJson(
  req: Request,
  options: { optional?: boolean; kind?: keyof typeof requestBytes } = {},
): Promise<Record<string,unknown>> {
  const limit=requestBytes[options.kind ?? "json"];
  const overflow=()=>new HttpError(413, "Request body is too large.");
  if(Number(req.headers.get("content-length"))>limit) throw overflow();
  const reader=req.body?.getReader();
  let size=0;
  const chunks: Uint8Array[]=[];
  if(reader){
    try{
      for(;;){
        const {value,done}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>limit){
          void reader.cancel().catch(()=>{});
          throw overflow();
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
  }
  if(!size && options.optional) return {};
  let result: unknown;
  try{
    result=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks,size)));
  } catch {
    throw new HttpError(400,"Invalid JSON body.");
  }
  if(!result || typeof result!=="object" || Array.isArray(result))
    throw new HttpError(400,"Expected an object.");
  return result as Record<string,unknown>;
}
