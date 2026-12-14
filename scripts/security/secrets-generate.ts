import { randomBytes } from "node:crypto";

const args = new Set(process.argv.slice(2));
const purpose = args.has("--blind-index")
  ? "blind-index"
  : args.has("--bearer")
    ? "bearer"
    : "data";
const reveal = args.has("--reveal");

function generateValue() {
  if (purpose === "bearer") {
    return randomBytes(32).toString("base64url");
  }
  return randomBytes(32).toString("base64");
}

const generated = generateValue();

if (!reveal) {
  console.log(
    JSON.stringify({
      ok: true,
      purpose,
      bytes: 32,
      encoding: purpose === "bearer" ? "base64url" : "base64",
      note: "Secret value suppressed by default. Use `npm run secrets:init` to write safely to .env.local or pass --reveal in an interactive local terminal only.",
    }),
  );
} else {
  console.log(generated);
}
