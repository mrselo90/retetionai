/* Plain links on purpose: this also renders outside the router's layouts. */
/* eslint-disable @next/next/no-html-link-for-pages */

/** The 404 page's content, also used outside the app's providers. */
export function NotFoundMessage({
  title,
  body,
  home,
  dashboard,
}: Record<'title' | 'body' | 'home' | 'dashboard', string>) {
  const link = 'rounded-full px-5 py-3 text-sm font-semibold';
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#f6f4ea] px-4 text-center text-[#0A3D2E]">
      <p className="text-sm font-semibold tracking-[0.24em]">404</p>
      <h1 className="!text-3xl !font-semibold">{title}</h1>
      <p className="max-w-md text-base">{body}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-3">
        <a href="/" className={`${link} bg-[#0A3D2E] text-white`}>
          {home}
        </a>
        <a href="/dashboard" className={`${link} border border-[#0A3D2E]/20`}>
          {dashboard}
        </a>
      </div>
    </main>
  );
}
