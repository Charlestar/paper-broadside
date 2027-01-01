// Only text tokens are annotated. Code, link targets and submitted HTML
// never become styling instructions.
export const tones = { 蓝: "blue", 橙: "orange", 绿: "green", 紫: "purple" };
export function decorate(md) {
  md.core.ruler.after("inline", "record-ink", state => {
    for (const block of state.tokens) {
      if (block.type !== "inline") continue;
      block.children = block.children.flatMap(token => {
        if (token.type !== "text") return [token];
        const chunks = [];
        let pos = 0;
        const plain = text => {
          const t = new state.Token("text","",0);
          t.content = text;
          chunks.push(t);
        };
        for (const m of token.content.matchAll(/==([^=\s](?:[^=\n]*[^=\s])?)==|\[\[([蓝橙绿紫])\|([^\]\n]+)\]\]/gu)) {
          plain(token.content.slice(pos,m.index));
          const tag = m[1] ? "mark" : "span";
          const start = new state.Token("ink_open",tag,1);
          start.attrSet("class","ink-" + (tones[m[2]] ?? "yellow"));
          chunks.push(start);
          plain(m[1] ?? m[3]);
          chunks.push(new state.Token("ink_close",tag,-1));
          pos = m.index + m[0].length;
        }
        if (!pos) return [token];
        plain(token.content.slice(pos));
        return chunks;
      });
    }
  });
  return md;
}
export function formatSelection(text, style) {
  if (!text.trim() || /[\r\n]/.test(text)) throw Error("请先选中一行中的文字");
  const clean = text.replace(/^(?:==(.+)==|\[\[[蓝橙绿紫]\|(.+)\]\]|\*\*(.+)\*\*)$/u,(_,a,b,c)=>a||b||c);
  if (style === "清除") return clean;
  if (style === "加粗") return "**" + clean + "**";
  if (style === "高亮" && !clean.includes("=")) return "==" + clean.trim() + "==";
  if (Object.hasOwn(tones,style) && !clean.includes("]")) return "[[" + style + "|" + clean + "]]";
  throw Error("所选内容包含格式分隔符，请缩小选区");
}
