// Every line marked `flagged` must be reported by a plugin of tooling/biome/, and no other line may be
// (tooling/scripts/check-lint-rules.mjs). Biome skips this file in `pnpm lint`.
declare const el: HTMLElement;
declare const origin: string;
declare const range: Range;
const built = new Function('return 1'); // flagged
const called = Function('x', 'return x'); // flagged
el.innerHTML = '<b>x</b>'; // flagged
el.outerHTML = 'x'; // flagged
el.insertAdjacentHTML('beforeend', 'x'); // flagged
document.write('x'); // flagged
range.createContextualFragment('<b>x</b>'); // flagged
el.textContent = 'safe';
window.postMessage({}, '*'); // flagged
window.postMessage({}, { targetOrigin: '*' }); // flagged
window.postMessage({}, { transfer: [], targetOrigin: "*" }); // flagged
window.postMessage({}, 'https://app.example');
window.postMessage({}, { targetOrigin: 'https://app.example', transfer: [] });
fetch('https://evil.example/x'); // flagged
fetch(`https://evil.example/${origin}`, {}); // flagged
fetch(`${origin}/v1/x`);
fetch('/v1/x');
setTimeout('alert(1)', 10); // flagged
setInterval(`x`, 10); // flagged
setTimeout(() => 1, 10);
window.open('https://x.example'); // flagged
window.open('https://x.example', '_blank'); // flagged
window.open('https://x.example', '_blank', 'width=10'); // flagged
window.open('https://x.example/noopener'); // flagged
window.open('https://x.example/noopener', '_blank', 'width=10'); // flagged
window.open('https://x.example', 'noopener', 'width=10'); // flagged
window.open('https://x.example', '_blank', 'noopener');
window.open('https://x.example', '_blank', 'noreferrer');
export { built, called };
