// XAIBO-PROD-796 (V1D, L05c-F4): the external-launch copy. macOS opens Apple's Terminal; Linux opens whatever x-terminal-emulator
// points to, so its copy never names Terminal. in: after a verb; name/Name: mid-sentence and at a sentence start.
export const terminalWords = (linux: boolean) =>
  (linux ? { in: 'in a terminal window', name: 'the terminal', Name: 'The terminal' } : { in: 'in Terminal', name: 'Terminal', Name: 'Terminal' });
