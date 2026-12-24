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

export function parseSideBySide(diffText: string): SideRow[] {
  const lines = diffText.split("\n");
  const rows: SideRow[] = [];
  let lNo = 0;
  let rNo = 0;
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

  for (const line of lines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode")
    ) {
      continue;
    }
    if (line.startsWith("@@")) {
      flushChanges();
      const m = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) {
        lNo = Number(m[1]);
        rNo = Number(m[2]);
      }
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("-")) {
      dels.push({ no: lNo++, text: line.slice(1) });
    } else if (line.startsWith("+")) {
      adds.push({ no: rNo++, text: line.slice(1) });
    } else if (line.startsWith("\\ No newline")) {
      continue;
    } else {
      flushChanges();
      const text = line.startsWith(" ") ? line.slice(1) : line;
      if (lNo === 0 && rNo === 0) {
        rows.push({
          kind: "line",
          leftText: text,
          leftType: "ctx",
          rightText: text,
          rightType: "ctx",
        });
      } else {
        rows.push({
          kind: "line",
          leftNo: lNo++,
          leftText: text,
          leftType: "ctx",
          rightNo: rNo++,
          rightText: text,
          rightType: "ctx",
        });
      }
    }
  }
  flushChanges();
  return rows;
}
