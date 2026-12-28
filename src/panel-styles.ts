// The styles of the approved pages, over Orca's theme variables. The outer padding is Craftar Graph's
// (`src/panel-styles.ts` there): 12 px at the sides, 24 px from 520 px on, and 2 or 13 px at the right of what scrolls.

export const PANEL_CSS = `
:root{--bg:var(--orca-background,#fff);--fg:var(--orca-foreground,#0a0a0a);--card:var(--orca-card,#fff);--mut:var(--orca-muted-foreground,#676767);--bd:var(--orca-border,#dcdcdc);--sec:var(--orca-secondary,#f5f5f5);--acc:var(--orca-accent,#e6e6e6);--ring:var(--orca-ring,#3557d4);
--run:color-mix(in oklab,#3557d4 90%,var(--fg));--attn:color-mix(in oklab,#b85900 86%,var(--fg));--ok:color-mix(in oklab,#1d7f45 90%,var(--fg))}
html.light{color-scheme:light}
html.dark{color-scheme:dark;--bg:var(--orca-background,#0a0a0a);--fg:var(--orca-foreground,#fafafa);--card:var(--orca-card,#171717);--mut:var(--orca-muted-foreground,#a1a1a1);--bd:var(--orca-border,#ffffff1f);--sec:var(--orca-secondary,#262626);--acc:var(--orca-accent,#404040);--ring:var(--orca-ring,#6b8afd);
--run:color-mix(in oklab,#6b8afd 86%,var(--fg));--attn:color-mix(in oklab,#f08a24 86%,var(--fg));--ok:color-mix(in oklab,#35b46a 86%,var(--fg))}
*{box-sizing:border-box}
html,body{height:100%;margin:0;background:transparent}
body{color:var(--fg);font:14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;overflow:hidden}
button{font:inherit;color:inherit;cursor:pointer}button:disabled{opacity:.5;cursor:default}
button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--ring);outline-offset:1px}
.p{height:100vh;display:flex;flex-direction:column;min-width:0}
.p header{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--bd);flex:none}
.logo{width:20px;height:20px;flex:none}
h1{margin:0;flex:1 1 0;min-width:0;font:800 14px/1.45 "JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;letter-spacing:-.04em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
h1 span{color:var(--mut);font-weight:400;margin-left:6px}
.dot{width:8px;height:8px;border-radius:50%;background:var(--ok);flex:none}.dot.off{background:var(--attn)}
.tabs{padding:10px 12px 0;flex:none}.vt{display:flex;width:fit-content;max-width:100%;gap:2px;padding:3px;border:1px solid var(--bd);border-radius:10px}
.vt button{border:0;background:none;color:var(--mut);font-size:13px;font-weight:500;padding:4px 12px;border-radius:7px;white-space:nowrap}
.vt button[aria-pressed=true]{color:var(--fg);background:var(--acc);font-weight:600}.vt i{font-style:normal;font-size:11px;font-weight:700;color:var(--attn)}
.c{flex:1 1 0;min-height:0;overflow:hidden auto;padding:10px 2px 24px 12px;display:flex;flex-direction:column;gap:10px;scrollbar-gutter:stable;scrollbar-width:thin}
.c>.b,.c>.lk{align-self:flex-start}.c>*{flex:none;min-width:0;overflow-wrap:anywhere}
.sec{margin:10px 0 0;font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--mut)}.sec:first-child{margin-top:0}.sec i{font-style:normal;color:var(--attn);margin-left:6px}
.card{background:var(--card);border:1px solid var(--bd);border-radius:12px;padding:10px 12px;min-width:0;display:flex;flex-direction:column;gap:8px}
.n{display:flex;flex-direction:column;gap:10px;align-items:flex-start}.n>.note,.n>.code{align-self:stretch}
.card.rows{gap:0;padding-block:4px}
.t{display:flex;gap:8px;justify-content:space-between;align-items:flex-start}.t b{font-size:14.5px;font-weight:650;min-width:0}
.m{color:var(--mut);font-size:12.5px;margin:0}.m strong{color:var(--fg)}
.msg{white-space:pre-wrap;margin:0;font-size:13.5px;max-height:190px;overflow:auto;border-left:2px solid var(--bd);padding-left:10px;scrollbar-width:thin}
.chip{flex:none;max-width:60%;overflow-wrap:anywhere;font-size:11.5px;font-weight:600;line-height:18px;padding:0 8px;border-radius:999px;color:var(--k,var(--mut));background:color-mix(in oklab,var(--k,var(--mut)) 15%,transparent)}
.run{--k:var(--run)}.attn{--k:var(--attn)}.ok{--k:var(--ok)}
.row{display:flex;gap:8px;align-items:center;padding:8px 0;border-top:1px solid var(--bd)}.row:first-child{border-top:0}
.row>div{flex:1 1 0;min-width:0}.row small{display:block;font-size:12px;color:var(--mut)}
.st{color:var(--k,var(--mut));font-size:12px;flex:none}.row>.st{max-width:45%;text-align:right}
.b{max-width:100%;overflow-wrap:anywhere;padding:4px 12px;font-size:13px;border:1px solid var(--bd);border-radius:6px;background:var(--sec);flex:none}.b:hover:not(:disabled),.lk:hover{background:var(--acc)}
.big{padding:8px 14px;width:100%;text-align:center}.pick{display:flex;flex-direction:column;gap:5px}
.go{font-weight:600;background:var(--fg);color:var(--bg);border-color:var(--fg)}.go:hover:not(:disabled){background:color-mix(in oklab,var(--fg) 85%,var(--bg))}
.w{width:100%;text-align:center}.fr{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.lk{border:0;background:none;color:var(--mut);font-size:12.5px;padding:3px 6px;margin-left:-6px;border-radius:6px;text-align:left;align-self:flex-start}
.note{margin:0;padding:6px 10px;background:color-mix(in oklab,var(--mut) 14%,transparent);border-radius:8px;font-size:12.5px;color:var(--mut)}
.note.attn{color:var(--attn);background:color-mix(in oklab,var(--attn) 13%,transparent)}
label{font-size:12.5px;color:var(--mut);display:block}
input,textarea{width:100%;display:block;padding:8px;border:1px solid var(--bd);border-radius:6px;background:transparent;color:var(--fg);font:inherit;margin-top:4px}textarea{min-height:110px;resize:vertical}
.code{font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;border:1px dashed var(--bd);border-radius:6px;padding:8px;overflow-wrap:anywhere}
.me{margin-left:18px}
.nm{border:0;background:none;padding:0;font:inherit;color:inherit;text-align:left;overflow-wrap:anywhere}.nm:hover{text-decoration:underline}
.pj{display:flex;flex-wrap:wrap;gap:0 8px;align-items:baseline;align-self:stretch;min-width:0;margin:10px 0 0;padding:0;border:0;background:none;text-align:left;overflow-wrap:anywhere;font-size:14px;font-weight:650}.sec+.pj{margin-top:0}
.pj i{font-style:normal;font-size:12px;font-weight:600;color:var(--attn)}.pj span,.pj small{color:var(--mut);font-weight:400;font-size:12px}.pj small{flex-basis:100%}.pj:hover{text-decoration:underline}
.row>.note{flex-basis:100%}
@media (max-width:259px){.vt button{padding:4px 7px;font-size:12px}.card{padding:9px 10px}.row{flex-wrap:wrap}.row>div{flex-basis:100%}.row>.st{max-width:100%;text-align:left}.t{flex-wrap:wrap}}
@media (min-width:520px){.p header{padding-left:24px;padding-right:24px}.tabs{padding-left:24px;padding-right:24px}.c{padding-left:24px;padding-right:13px}}
`
