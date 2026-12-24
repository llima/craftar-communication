// Craftar Communication panel entry: Orca builds a page around this module and only imports it,
// with the global `orca` (OrcaFrameApi) already defined. The panel starts at its top level.
// It reaches no network and stores nothing.

const style = document.createElement('style')
style.textContent = `
  body { font-family: system-ui, sans-serif; padding: 1rem; color: var(--orca-foreground, #333); }
  h1 { font-size: 1.25rem; margin: 0 0 1rem 0; }
  .message { opacity: 0.7; }
`
document.head.appendChild(style)

const header = document.createElement('h1')
header.textContent = 'Craftar Communication'
document.body.appendChild(header)

const message = document.createElement('p')
message.className = 'message'
message.textContent = 'Not connected yet.'
document.body.appendChild(message)
