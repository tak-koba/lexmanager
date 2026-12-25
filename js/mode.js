// 開いたアドレスで、どの形で動いているかを見分ける。DESIGN.md §1・設計書 2026-12-26-cms-tailscale
//   'pc'      … 事務所PCの CMS（http://127.0.0.1:8770 など）
//   'tailnet' … iPhone から Tailscale 経由で事務所PCの CMS を開いたもの（https://….ts.net/cms/）
//   'pages'   … 古い GitHub Pages 版（iPhone の中にデータを持つ）
export function appMode(loc = globalThis.location) {
  const host = String((loc && loc.hostname) || '').toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1') return 'pc';
  if (host.endsWith('.ts.net')) return 'tailnet';
  return 'pages';
}

export function isPhone(loc) {
  return appMode(loc) !== 'pc';
}
