// metadata/template.ts
export type TemplatePart =
  | { kind: "text"; text: string }
  | { kind: "token"; id: string };

const TOKEN = /^\{([a-z][a-z0-9-]*)\}/;

export function parseTemplate(s: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let text = "";
  const flush = () => {
    if (text) parts.push({ kind: "text", text });
    text = "";
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const next = s[i + 1];
    if (c === "\\" && next !== undefined && "{}\\".includes(next)) {
      text += next;
      i++;
    } else if (c === "{") {
      const m = TOKEN.exec(s.slice(i));
      if (!m) {
        text += c;
        continue;
      }
      flush();
      parts.push({ kind: "token", id: m[1]! });
      i += m[0].length - 1;
    } else text += c;
  }
  flush();
  return parts;
}

export function serializeTemplate(parts: TemplatePart[]): string {
  return parts
    .map((p) =>
      p.kind === "token" ? `{${p.id}}` : p.text.replace(/[{}\\]/g, "\\$&")
    )
    .join("");
}

export function renderTemplate(
  parts: TemplatePart[],
  values: Record<string, string>,
): string {
  return parts.map((p) => (p.kind === "token" ? values[p.id] ?? "" : p.text))
    .join("");
}

export function insertToken(parts: TemplatePart[], id: string): TemplatePart[] {
  const last = parts.at(-1);
  const spaced = !last || (last.kind === "text" && /\s$/.test(last.text));
  return [
    ...parts,
    ...(spaced ? [] : [{ kind: "text", text: " " } as const]),
    { kind: "token", id },
  ];
}

export function addText(parts: TemplatePart[]): TemplatePart[] {
  return [...parts, { kind: "text", text: "" }];
}

export function removePart(parts: TemplatePart[], i: number): TemplatePart[] {
  return parts.filter((_, j) => j !== i);
}

export function movePart(
  parts: TemplatePart[],
  i: number,
  by: -1 | 1,
): TemplatePart[] {
  const out = [...parts];
  const j = i + by;
  if (i < 0 || i >= out.length || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

export function setText(
  parts: TemplatePart[],
  i: number,
  text: string,
): TemplatePart[] {
  return parts.map((
    p,
    j,
  ) => (j === i && p.kind === "text" ? { ...p, text } : p));
}
