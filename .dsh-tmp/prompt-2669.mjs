import { createHash } from "node:crypto";
import { loadAnalyzeInput, buildMaterial } from "@aihot/backend/editorial/input";
import { STRUCTURE_SYSTEM } from "@aihot/backend/editorial/analyze";
const a = await loadAnalyzeInput("sqiwugqvruts2vjr7ixsst21s");
if (!a) throw new Error("article not found");
const user = buildMaterial(a);
const sha = (s) => createHash("sha256").update(s).digest("hex");
console.log(JSON.stringify({
  system: STRUCTURE_SYSTEM,
  user,
  userChars: user.length,
  systemHash: sha(STRUCTURE_SYSTEM),
  userHash: sha(user),
  source: a.source,
  title: a.title,
  url: a.url,
  publishedAt: a.publishedAt,
  publicationTime: a.publicationTime,
}, null, 1));
process.exit(0);
