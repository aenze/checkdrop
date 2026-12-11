// Prepares the release files in <dir>: pins the Checkdrop images in compose.yaml to the digests the
// registry returned for this build, then writes release.json with the version, the pinned images
// and the SHA-256 of the files the updater downloads. One line, so install.sh can read it without
// jq or Node.
//   node scripts/release/manifest.mjs <x.y.z> <image-prefix> <dir> <server-digest> <web-digest>
// A digest is sha256:<64 hex>. A tag can be pushed again; a digest always names the same image.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const usage = "Usage: manifest.mjs <x.y.z> <image-prefix> <dir> <server-digest> <web-digest>";
const stop = (message) => {
  console.error(message);
  process.exit(2);
};

const [version, prefix, dir, serverDigest, webDigest, ...rest] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !prefix || !dir || rest.length > 0) stop(usage);
if (!/^[a-z0-9][a-z0-9._/-]*$/.test(prefix)) stop(`Image prefix must be lowercase: ${prefix}`);
const digests = { server: serverDigest, web: webDigest };
for (const [image, digest] of Object.entries(digests)) {
  if (!/^sha256:[a-f0-9]{64}$/.test(digest ?? "")) {
    stop(`The ${image} digest must be sha256:<64 hex characters>. ${usage}`);
  }
}

// compose.yaml names each image as ${CHECKDROP_IMAGE_PREFIX…}-<image>:${CHECKDROP_VERSION…}.
// The digest is appended, so an installation that sets CHECKDROP_IMAGE_PREFIX keeps its registry
// but still gets exactly this build.
const composePath = join(dir, "compose.yaml");
const lines = readFileSync(composePath, "utf8").split("\n");
for (const [image, digest] of Object.entries(digests)) {
  const pattern = new RegExp(
    `^(\\s*image: \\$\\{CHECKDROP_IMAGE_PREFIX:-[^}]+\\}-${image}:\\$\\{CHECKDROP_VERSION(?::\\?[^}]*)?\\})\\s*$`,
  );
  const found = lines.flatMap((line, index) => (pattern.test(line) ? [index] : []));
  if (found.length !== 1) {
    stop(
      `compose.yaml must name the ${image} image exactly once by version; found ${found.length}.`,
    );
  }
  lines[found[0]] = lines[found[0]].replace(pattern, `$1@${digest}`);
}
const unpinned = lines.filter(
  (line) =>
    /^\s*image:.*CHECKDROP_IMAGE_PREFIX/.test(line) && !/@sha256:[a-f0-9]{64}\s*$/.test(line),
);
if (unpinned.length > 0)
  stop(`compose.yaml has a Checkdrop image without a digest: ${unpinned[0].trim()}`);
writeFileSync(composePath, lines.join("\n"));

const sha = (file) =>
  createHash("sha256")
    .update(readFileSync(join(dir, file)))
    .digest("hex");
const manifest = {
  version,
  images: {
    server: `${prefix}-server:${version}@${digests.server}`,
    web: `${prefix}-web:${version}@${digests.web}`,
  },
  files: { checkdrop: sha("checkdrop"), "compose.yaml": sha("compose.yaml") },
};
writeFileSync(join(dir, "release.json"), `${JSON.stringify(manifest)}\n`);
console.log(JSON.stringify(manifest));
