import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash, verify } from "node:crypto";

const read = (file) => readFileSync(file, "utf8");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const [mode, tag] = process.argv.slice(2);
const version = JSON.parse(read("package.json")).version;
const config = JSON.parse(read("src-tauri/tauri.conf.json"));
const files = [
  "package.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
];
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.equal(config.version, version);
for (const file of files.slice(2))
  assert.ok(
    read(file).includes('name = "gitcanvas"\nversion = "' + version + '"'),
    file,
  );

if (mode === "check" || mode === "manifest") {
  assert.equal(tag, "v" + version);
  if (mode === "manifest") {
    const bundle = "src-tauri/target/release/bundle";
    const archive = "GitCanvas.app.tar.gz";
    const dmg = "GitCanvas_" + version + "_aarch64.dmg";
    const path = bundle + "/macos/" + archive;
    const signature = read(path + ".sig").trim();
    // Check the Minisign prehashed signature against the embedded public key before publishing.
    const decode = (value) => Buffer.from(value, "base64");
    const key = decode(
      decode(config.plugins.updater.pubkey).toString().split("\n")[1],
    );
    const [, raw, comment, globalSignature] = decode(signature)
      .toString()
      .split("\n");
    const sig = decode(raw);
    assert.equal(sig.subarray(0, 2).toString(), "ED");
    assert.ok(key.subarray(2, 10).equals(sig.subarray(2, 10)));
    const publicKey = {
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        key.subarray(10),
      ]),
      format: "der",
      type: "spki",
    };
    const digest = createHash("blake2b512").update(readFileSync(path)).digest();
    assert.ok(
      verify(null, digest, publicKey, sig.subarray(10)),
      "更新包签名无效",
    );
    assert.ok(
      comment.startsWith("trusted comment: ") &&
        comment.endsWith("\tversion:" + version),
    );
    const signedComment = Buffer.concat([
      sig.subarray(10),
      Buffer.from(comment.slice("trusted comment: ".length)),
    ]);
    assert.ok(
      verify(null, signedComment, publicKey, decode(globalSignature)),
      "版本签名无效",
    );
    const notes = read("RELEASE.md").trim();
    assert.ok(notes);
    const url =
      "https://github.com/aoldiot/gitcanvas/releases/download/" +
      tag +
      "/" +
      archive;
    const output = "dist/publish/";
    mkdirSync(output, { recursive: true });
    copyFileSync(path, output + archive);
    copyFileSync(path + ".sig", output + archive + ".sig");
    copyFileSync(bundle + "/dmg/" + dmg, output + dmg);
    writeFileSync("dist/release-notes.md", notes);
    writeFileSync(
      output + "latest.json",
      JSON.stringify(
        {
          version,
          notes,
          pub_date: new Date().toISOString(),
          platforms: { "darwin-aarch64": { signature, url } },
        },
        null,
        2,
      ),
    );
  }
} else {
  assert.ok(
    ["patch", "minor", "major"].includes(mode),
    "使用 pnpm release patch、minor 或 major",
  );
  assert.equal(git("branch", "--show-current"), "main");
  assert.equal(
    git("status", "--porcelain", "--untracked-files=no"),
    "",
    "请先提交已跟踪文件的更改",
  );
  assert.equal(
    git("remote", "get-url", "--push", "origin")
      .replace(/\.git$/, "")
      .replace("git@github.com:", "https://github.com/"),
    "https://github.com/aoldiot/gitcanvas",
  );
  git("fetch", "origin", "main", "--tags");
  git("merge-base", "--is-ancestor", "origin/main", "HEAD");
  const parts = version.split(".").map(Number);
  const index = ["major", "minor", "patch"].indexOf(mode);
  parts[index]++;
  parts.fill(0, index + 1);
  const next = parts.join(".");
  assert.equal(git("tag", "-l", "v" + next), "");
  for (const file of files) {
    const before = read(file);
    const marker = file.includes("Cargo")
      ? 'name = "gitcanvas"\nversion = "' + version + '"'
      : '"version": "' + version + '"';
    assert.ok(before.includes(marker));
    writeFileSync(file, before.replace(marker, marker.replace(version, next)));
  }
  git("commit", "-m", "release: v" + next, "--", ...files);
  git("tag", "v" + next);
  git("push", "--atomic", "origin", "HEAD:main", "refs/tags/v" + next);
  console.log("已推送 v" + next + "，请查看 GitHub Actions 发布结果");
}
