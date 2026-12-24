export type SideRow =
  | { kind: "hunk"; text: string }
  | {
      kind: "line";
      leftNo?: number;
      leftText: string;
      leftType: "ctx" | "del" | "empty";
      rightNo?: number;
      rightText: string;
      rightType: "ctx" | "add" | "empty";
    };

export function unifiedRows(text: string) {
  let left = 0,
    right = 0,
    inHunk = false;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((text) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (match) {
      left = Number(match[1]);
      right = Number(match[2]);
      inHunk = true;
    } else if (text.startsWith("diff --git ")) inHunk = false;
    const type = !inHunk
      ? "meta"
      : text.startsWith("+")
        ? "add"
        : text.startsWith("-")
          ? "del"
          : text.startsWith(" ")
            ? "ctx"
            : "meta";
    return {
      text,
      type,
      leftNo: type === "del" || type === "ctx" ? left++ : undefined,
      rightNo: type === "add" || type === "ctx" ? right++ : undefined,
    };
  });
}

export function parseSideBySide(diffText: string): SideRow[] {
  const rows: SideRow[] = [];
  let dels: Array<{ no: number; text: string }> = [];
  let adds: Array<{ no: number; text: string }> = [];

  const flushChanges = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) {
      const d = dels[i];
      const a = adds[i];
      rows.push({
        kind: "line",
        leftNo: d?.no,
        leftText: d ? d.text : "",
        leftType: d ? "del" : "empty",
        rightNo: a?.no,
        rightText: a ? a.text : "",
        rightType: a ? "add" : "empty",
      });
    }
    dels = [];
    adds = [];
  };

  for (const { text, type, leftNo, rightNo } of unifiedRows(diffText)) {
    if (type === "del") dels.push({ no: leftNo!, text: text.slice(1) });
    else if (type === "add") adds.push({ no: rightNo!, text: text.slice(1) });
    else if (type === "ctx") {
      flushChanges();
      rows.push({
        kind: "line",
        leftNo,
        rightNo,
        leftType: "ctx",
        rightType: "ctx",
        leftText: text.slice(1),
        rightText: text.slice(1),
      });
    } else if (
      text &&
      !/^(diff --git |index |--- |\+\+\+ |new file mode|deleted file mode)/.test(
        text,
      )
    ) {
      flushChanges();
      rows.push({ kind: "hunk", text });
    }
  }
  flushChanges();
  return rows;
}
