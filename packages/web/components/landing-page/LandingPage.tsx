'use client';

import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { LanguageSwitch } from '@/components/site/LanguageSwitch';
import { publicPath } from '@/lib/publicPages';
import type { LandingCopy, RichText } from './copy';

// ─── Language ───────────────────────────────────────────
// The words come from the server page (copy.ts), in the page's language.
const CopyContext = createContext<{ copy: LandingCopy; locale: string } | null>(null);

function useCopy() {
  const value = useContext(CopyContext);
  if (!value) throw new Error('useCopy outside LandingPage');
  return value;
}

/** Turkish sign-in goes through /tr, which also stores the language. */
const loginHref = (locale: string) => (locale === 'tr' ? '/tr/login' : '/login');

const Emphasised = ({ parts }: { parts: [string, string, string] }) => (
  <>
    {parts[0]}
    <span className="em">{parts[1]}</span>
    {parts[2]}
  </>
);

const Rich = ({ text }: { text: RichText }) => (
  <>
    {text.map((part, i) =>
      typeof part === 'string' ? (
        part
      ) : (
        <Link
          key={i}
          href={part.href}
          style={{ textDecoration: 'underline', textUnderlineOffset: 3 }}
        >
          {part.text}
        </Link>
      )
    )}
  </>
);

// ─── Icon atoms ────────────────────────────────────────
type IconName =
  'arrow' | 'chat' | 'sparkle' | 'chart' | 'refresh' | 'bolt' | 'shield' | 'sun' | 'moon' | 'check';
const PATHS: Record<IconName, React.ReactNode> = {
  arrow: (
    <path
      d="M5 12h14m-6-6 6 6-6 6"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
  check: (
    <path
      d="M4 8l3 3 7-7"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ),
  sparkle: (
    <path
      d="M10 2l1.5 4.5L16 8l-4.5 1.5L10 14l-1.5-4.5L4 8l4.5-1.5L10 2z"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
      strokeLinejoin="round"
    />
  ),
  chat: (
    <path
      d="M3 5a2 2 0 012-2h10a2 2 0 012 2v6a2 2 0 01-2 2H8l-4 3v-3H5a2 2 0 01-2-2V5z"
      stroke="currentColor"
      strokeWidth="1.4"
      fill="none"
      strokeLinejoin="round"
    />
  ),
  chart: (
    <path
      d="M3 14V8M8 14V4M13 14v-7"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  ),
  bolt: (
    <path
      d="M10 2L4 10h4l-1 6 6-8H9l1-6z"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
      strokeLinejoin="round"
    />
  ),
  shield: (
    <path
      d="M10 2L3 5v5c0 4 3.5 7 7 8 3.5-1 7-4 7-8V5l-7-3z"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
      strokeLinejoin="round"
    />
  ),
  refresh: (
    <>
      <path
        d="M3 10a7 7 0 0112-5l2 2M17 10a7 7 0 01-12 5l-2-2"
        stroke="currentColor"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M17 3v4h-4M3 17v-4h4"
        stroke="currentColor"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  sun: (
    <>
      <circle cx="10" cy="10" r="3.5" stroke="currentColor" strokeWidth="1.4" fill="none" />
      <path
        d="M10 2v2M10 16v2M18 10h-2M4 10H2M15.5 4.5l-1.5 1.5M6 14l-1.5 1.5M15.5 15.5L14 14M6 6L4.5 4.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </>
  ),
  moon: (
    <path
      d="M16 11.5A6 6 0 1 1 8.5 4a5 5 0 0 0 7.5 7.5z"
      stroke="currentColor"
      strokeWidth="1.4"
      fill="none"
      strokeLinejoin="round"
    />
  ),
};
const Icon = ({ name, size = 16 }: { name: IconName; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 20 20"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    {PATHS[name]}
  </svg>
);

const SectionMeta = ({ children }: { children: React.ReactNode }) => (
  <div className="lsection-meta">{children}</div>
);

// Recete installs from the Shopify App Store: that is where billing and the
// store connection are set up, so every primary call to action goes there.
const APP_STORE_URL = 'https://apps.shopify.com/recete';

function InstallButton({
  className,
  onClick,
  label,
  style,
}: {
  className: string;
  onClick?: () => void;
  label?: string;
  style?: React.CSSProperties;
}) {
  const { copy } = useCopy();
  return (
    <a
      href={APP_STORE_URL}
      className={className}
      onClick={onClick}
      style={style}
      target="_blank"
      rel="noopener noreferrer"
    >
      {label ?? copy.install} <Icon name="arrow" size={13} />
    </a>
  );
}

// ─── NavBar ─────────────────────────────────────────────
function NavBar({ theme, onToggleTheme }: { theme: string; onToggleTheme: () => void }) {
  const { copy, locale } = useCopy();
  const t = copy.nav;
  const [menuOpen, setMenuOpen] = useState(false);
  const close = () => setMenuOpen(false);

  return (
    <div className="lnav">
      <div className="lcontainer lnav-inner">
        <div className="lnav-logo">
          <div className="lnav-logo-mark">R</div>
          <span>Recete</span>
          <span className="lnav-logo-tag">{t.tag}</span>
        </div>
        <nav className="lnav-links">
          {t.links.map((l) => (
            <a key={l.href} href={l.href}>
              {l.label}
            </a>
          ))}
        </nav>
        <div className="lnav-cta">
          <button
            className="lbtn lbtn-outline lnav-theme-toggle"
            onClick={onToggleTheme}
            aria-label={t.toggleTheme}
            style={{ gap: 6, paddingLeft: 10, paddingRight: 12 }}
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={14} />
            <span style={{ fontSize: 13 }}>{theme === 'dark' ? t.light : t.dark}</span>
          </button>
          <LanguageSwitch path="/" locale={locale} className="lbtn lbtn-ghost lnav-login" />
          <a href={loginHref(locale)} className="lbtn lbtn-ghost lnav-login">
            {t.login}
          </a>
          <InstallButton className="lbtn lbtn-primary lnav-cta-signup" />
          {/* Hamburger — mobile only */}
          <button
            className="lnav-hamburger"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label={t.openMenu}
            aria-expanded={menuOpen}
          >
            <span />
            <span />
            <span />
          </button>
        </div>
      </div>
      {/* Mobile dropdown menu */}
      {menuOpen && (
        <div className="lnav-mobile-menu">
          <div className="lnav-mobile-links">
            {t.links.map((l) => (
              <a key={l.href} href={l.href} onClick={close}>
                {l.label}
              </a>
            ))}
          </div>
          <div className="lnav-mobile-actions">
            <LanguageSwitch path="/" locale={locale} className="lbtn lbtn-ghost" />
            <a
              href={loginHref(locale)}
              className="lbtn lbtn-outline"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={close}
            >
              {t.login}
            </a>
            <InstallButton
              className="lbtn lbtn-primary"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={close}
            />
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Hero ────────────────────────────────────────────────
type ChatLine = LandingCopy['hero']['chat'][number];

function TypingDots() {
  return (
    <div className="lwa-typing">
      <span />
      <span />
      <span />
    </div>
  );
}

function Bubble({ b }: { b: ChatLine }) {
  return (
    <div className={`lwa-bubble ${b.side}`}>
      {b.img && <div className="lwa-img">[ {b.img} ]</div>}
      {b.text}
      <span className="lwa-time">
        {b.time}
        {b.side === 'out' && <span className="lwa-tick"> ✓✓</span>}
      </span>
    </div>
  );
}

function HeroPhone() {
  const { copy } = useCopy();
  const script = copy.hero.chat;
  const [shown, setShown] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  // `typing` used to be state that the effect set synchronously, which cascades
  // renders. It is simply "the current step is an outgoing message", so it is
  // derived — the dots show for exactly the same 1100ms window as before.
  const typing = shown < script.length && script[shown].side === 'out';

  useEffect(() => {
    if (shown >= script.length) {
      const t = setTimeout(() => setShown(0), 3500);
      return () => clearTimeout(t);
    }
    const delay = script[shown].side === 'out' ? 1100 : 900;
    const t = setTimeout(() => setShown((s) => s + 1), delay);
    return () => clearTimeout(t);
  }, [shown, script]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [shown, typing]);

  return (
    <div className="lphone-wrap">
      <div className="lphone-tag" style={{ top: 50, left: -20 }}>
        <span className="ltdot" />
        {copy.hero.tags[0]}
      </div>
      <div className="lphone-tag" style={{ top: 200, right: -40 }}>
        <span className="ltdot" />
        {copy.hero.tags[1]}
      </div>
      <div className="lphone-tag" style={{ bottom: 70, left: -30 }}>
        <span className="ltdot" />
        {copy.hero.tags[2]}
      </div>
      <div className="lphone">
        <div className="lphone-screen">
          <div className="lwa-header">
            <span style={{ fontSize: 18, opacity: 0.9 }}>‹</span>
            <div className="lwa-avatar">R</div>
            <div className="lwa-meta">
              <div className="lwa-name">Recete · Olive & Oak</div>
              <div className="lwa-status">{copy.phone.status}</div>
            </div>
          </div>
          <div className="lwa-body" ref={scrollRef}>
            <div className="lwa-day">{copy.phone.today}</div>
            {script.slice(0, shown).map((b, i) => (
              <Bubble key={i} b={b} />
            ))}
            {typing && <TypingDots />}
          </div>
          <div className="lwa-footer">
            <div className="lwa-input">{copy.phone.message}</div>
            <div className="lwa-send">➤</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Hero() {
  const t = useCopy().copy.hero;
  return (
    <section
      className="lsection lhero-section"
      style={{ borderBottom: 'none', overflow: 'visible' }}
    >
      <div className="lcontainer lhero-grid">
        <div>
          <div className="leyebrow">
            <span className="ldot" />
            <span>{t.eyebrow}</span>
          </div>
          <h1 className="lh-display" style={{ marginTop: 24 }}>
            <Emphasised parts={t.title} />
          </h1>
          <p
            style={{
              marginTop: 22,
              fontSize: 17,
              color: 'var(--link-2)',
              maxWidth: 480,
              lineHeight: 1.55,
            }}
          >
            {t.body}
          </p>
          <div
            className="lhero-cta"
            style={{ marginTop: 32, display: 'flex', gap: 10, alignItems: 'center' }}
          >
            <InstallButton className="lbtn lbtn-primary lbtn-lg" />
            <a href="#how-it-works" className="lbtn lbtn-outline lbtn-lg">
              {t.howItWorks}
            </a>
          </div>
          <div
            style={{
              marginTop: 14,
              fontSize: 12,
              color: 'var(--link-3)',
              fontFamily: 'var(--font-mono, monospace)',
            }}
          >
            {t.note}
          </div>
          {/* Product facts, not outcome figures: the numbers that used to sit here
              (−32% returns, 94% CSAT) were never measured. */}
          <div
            style={{
              marginTop: 36,
              display: 'flex',
              gap: 32,
              fontSize: 12,
              color: 'var(--link-3)',
              fontFamily: 'var(--font-mono, monospace)',
              letterSpacing: '0.02em',
              flexWrap: 'wrap',
            }}
          >
            {t.facts.map((item) => (
              <span key={item.v} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: 'var(--link)', fontSize: 13, fontWeight: 500 }}>
                  {item.k}
                </span>{' '}
                {item.v}
              </span>
            ))}
          </div>
        </div>
        <div className="lhero-phone">
          <HeroPhone />
        </div>
      </div>
    </section>
  );
}

// ─── ProofBar ────────────────────────────────────────────
// Facts about the product. This used to be a row of store "logos" under
// "Trusted by Shopify stores across the UK & EU" — none of them were customers.
function ProofBar() {
  const t = useCopy().copy.proof;
  return (
    <section
      className="lproof-section"
      style={{ borderBottom: '1px solid var(--lline)', borderTop: '1px solid var(--lline)' }}
    >
      <div className="lcontainer lproof-inner">
        <div
          className="lproof-label"
          style={{
            fontFamily: 'var(--font-mono, monospace)',
            fontSize: 11,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
            color: 'var(--link-3)',
            maxWidth: 180,
            lineHeight: 1.4,
          }}
        >
          {t.label}
        </div>
        <div className="lproof-logos">
          {t.facts.map((fact) => (
            <div
              key={fact}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                color: 'var(--link-2)',
                fontWeight: 500,
                fontSize: 13.5,
              }}
            >
              <Icon name="check" size={14} />
              {fact}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ─── Features ───────────────────────────────────────────
const FEATURE_ICONS: IconName[] = ['chat', 'sparkle', 'chart', 'refresh', 'bolt', 'shield'];

function Features() {
  const t = useCopy().copy.features;
  return (
    <section id="features" className="lsection">
      <div className="lcontainer">
        <div className="lsection-head">
          <div>
            <SectionMeta>{t.eyebrow}</SectionMeta>
            <h2 className="lh-section">
              <Emphasised parts={t.title} />
            </h2>
          </div>
          <p className="llead">{t.lead}</p>
        </div>
        <div className="lfeatures-grid">
          {t.items.map((f, i) => (
            <div key={i} className="lfeature">
              <div className="lfeature-icon">
                <Icon name={FEATURE_ICONS[i]} size={18} />
              </div>
              <h3 style={{ fontSize: 17, fontWeight: 500, letterSpacing: '-0.015em', margin: 0 }}>
                {f.title}
              </h3>
              <p
                style={{
                  margin: 0,
                  fontSize: 14,
                  lineHeight: 1.55,
                  color: 'var(--link-3)',
                  flex: 1,
                }}
              >
                {f.body}
              </p>
              <div className="lfeature-tags">
                {f.tags.map((tag) => (
                  <span key={tag} className="lfeature-tag">
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ─── Demo ───────────────────────────────────────────────
function DemoPhone({ scenario }: { scenario: LandingCopy['demo']['scenarios'][number] }) {
  const { copy } = useCopy();
  const [shown, setShown] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  // No reset effect here: the call site passes key={scenario.id}, so switching
  // scenario remounts this component and `shown` starts at 0 naturally. The
  // previous effect set state synchronously, which cascaded an extra render.
  useEffect(() => {
    if (shown >= scenario.script.length) return;
    const t = setTimeout(() => setShown((s) => s + 1), 750);
    return () => clearTimeout(t);
  }, [shown, scenario.script.length]);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [shown]);

  return (
    <div className="lphone-wrap">
      <div className="lphone">
        <div className="lphone-screen">
          <div className="lwa-header">
            <span style={{ fontSize: 18, opacity: 0.9 }}>‹</span>
            <div className="lwa-avatar">R</div>
            <div className="lwa-meta">
              <div className="lwa-name">Recete · Demo</div>
              <div className="lwa-status">{copy.phone.demoStatus}</div>
            </div>
          </div>
          <div className="lwa-body" ref={ref}>
            <div className="lwa-day">{copy.phone.today}</div>
            {scenario.script.slice(0, shown).map((b, i) => (
              <div key={i} className={`lwa-bubble ${b.side}`}>
                {b.img && <div className="lwa-img">[ {b.img} ]</div>}
                {b.text}
                <span className="lwa-time">
                  {b.time}
                  {b.tick && <span className="lwa-tick"> ✓✓</span>}
                </span>
              </div>
            ))}
          </div>
          <div className="lwa-footer">
            <div className="lwa-input">{copy.phone.message}</div>
            <div className="lwa-send">➤</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Demo() {
  const t = useCopy().copy.demo;
  const [active, setActive] = useState(0);
  return (
    <section id="demo" className="lsection">
      <div className="lcontainer">
        <SectionMeta>{t.eyebrow}</SectionMeta>
        <div className="ldemo-grid">
          <div className="ldemo-left">
            <h2 className="lh-section">
              <Emphasised parts={t.title} />
            </h2>
            <p className="llead" style={{ marginTop: 16 }}>
              {t.lead}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 32 }}>
              {t.scenarios.map((s, i) => (
                <button
                  key={s.id}
                  className={`ldemo-scenario${active === i ? ' active' : ''}`}
                  onClick={() => setActive(i)}
                >
                  <span
                    style={{
                      fontFamily: 'var(--font-mono, monospace)',
                      fontSize: 11,
                      color: 'var(--link-3)',
                      paddingTop: 2,
                      minWidth: 24,
                    }}
                  >
                    0{i + 1}
                  </span>
                  <span>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        color: 'var(--link)',
                        textAlign: 'left',
                      }}
                    >
                      {s.title}
                    </div>
                    <div
                      style={{
                        fontSize: 12.5,
                        color: 'var(--link-3)',
                        marginTop: 2,
                        lineHeight: 1.45,
                        textAlign: 'left',
                      }}
                    >
                      {s.desc}
                    </div>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div
            className="ldemo-phone"
            style={{ display: 'flex', justifyContent: 'center', alignItems: 'center' }}
          >
            <DemoPhone key={t.scenarios[active].id} scenario={t.scenarios[active]} />
          </div>
        </div>
      </div>
    </section>
  );
}

// ─── HowItWorks ─────────────────────────────────────────
function HowItWorks() {
  const t = useCopy().copy.how;
  return (
    <section id="how-it-works" className="lsection">
      <div className="lcontainer">
        <div className="lsection-head lsection-head-nb">
          <div>
            <SectionMeta>{t.eyebrow}</SectionMeta>
            <h2 className="lh-section">
              <Emphasised parts={t.title} />
            </h2>
          </div>
          <p className="llead">{t.lead}</p>
        </div>
        <div className="lhowit">
          <div className="lhow-step">
            <div
              style={{
                fontFamily: 'var(--font-mono, monospace)',
                fontSize: 11,
                color: 'var(--link-3)',
                marginBottom: 14,
                letterSpacing: '0.04em',
              }}
            >
              {t.connect.step}
            </div>
            <h3
              style={{
                fontSize: 22,
                fontWeight: 500,
                letterSpacing: '-0.02em',
                margin: '0 0 10px',
              }}
            >
              {t.connect.title}
            </h3>
            <p
              style={{
                margin: '0 0 16px',
                fontSize: 14.5,
                color: 'var(--link-3)',
                lineHeight: 1.55,
                maxWidth: 320,
              }}
            >
              {t.connect.body}
            </p>
            <div className="lhow-visual" style={{ display: 'grid', gap: 8 }}>
              <div style={{ color: 'var(--link-3)' }}>$ shopify install recete</div>
              {t.connect.done.map((line) => (
                <div key={line} style={{ color: 'var(--laccent-ink)' }}>
                  → {line}
                </div>
              ))}
            </div>
          </div>
          <div className="lhow-step">
            <div
              style={{
                fontFamily: 'var(--font-mono, monospace)',
                fontSize: 11,
                color: 'var(--link-3)',
                marginBottom: 14,
                letterSpacing: '0.04em',
              }}
            >
              {t.teach.step}
            </div>
            <h3
              style={{
                fontSize: 22,
                fontWeight: 500,
                letterSpacing: '-0.02em',
                margin: '0 0 10px',
              }}
            >
              {t.teach.title}
            </h3>
            <p
              style={{
                margin: '0 0 16px',
                fontSize: 14.5,
                color: 'var(--link-3)',
                lineHeight: 1.55,
                maxWidth: 320,
              }}
            >
              {t.teach.body}
            </p>
            <div className="lhow-visual" style={{ display: 'grid', gap: 8 }}>
              {t.teach.done.map(([what, state]) => (
                <div key={what}>
                  {what} <span style={{ color: 'var(--laccent-ink)' }}>· {state}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="lhow-step">
            <div
              style={{
                fontFamily: 'var(--font-mono, monospace)',
                fontSize: 11,
                color: 'var(--link-3)',
                marginBottom: 14,
                letterSpacing: '0.04em',
              }}
            >
              {t.measure.step}
            </div>
            <h3
              style={{
                fontSize: 22,
                fontWeight: 500,
                letterSpacing: '-0.02em',
                margin: '0 0 10px',
              }}
            >
              {t.measure.title}
            </h3>
            <p
              style={{
                margin: '0 0 16px',
                fontSize: 14.5,
                color: 'var(--link-3)',
                lineHeight: 1.55,
                maxWidth: 320,
              }}
            >
              {t.measure.body}
            </p>
            <div className="lhow-visual" style={{ display: 'grid', gap: 6 }}>
              <div style={{ color: 'var(--link-3)' }}>{t.measure.example}</div>
              {t.measure.figures.map(([label, value]) => (
                <div key={label} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{label}</span>
                  <span style={{ color: 'var(--laccent-ink)' }}>{value}</span>
                </div>
              ))}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  paddingTop: 6,
                  borderTop: '1px solid var(--lline)',
                }}
              >
                <span>{t.measure.sentiment[0]}</span>
                <span style={{ fontWeight: 600 }}>{t.measure.sentiment[1]}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ─── Consent & GDPR ─────────────────────────────────────
// Replaces a testimonials section whose quotes, names and metrics were made up.
function Consent() {
  const t = useCopy().copy.consent;
  return (
    <section id="consent" className="lsection">
      <div className="lcontainer">
        <div className="lsection-head lsection-head-nb">
          <div>
            <SectionMeta>{t.eyebrow}</SectionMeta>
            <h2 className="lh-section">
              <Emphasised parts={t.title} />
            </h2>
          </div>
          <p className="llead">{t.lead}</p>
        </div>
        <div className="ltest-grid ltest-grid-mt">
          {t.points.map((point) => (
            <div key={point.title} className="ltest">
              <div className="lfeature-icon">
                <Icon name="shield" size={18} />
              </div>
              <div
                style={{
                  fontSize: 17,
                  fontWeight: 500,
                  letterSpacing: '-0.015em',
                  color: 'var(--link)',
                }}
              >
                {point.title}
              </div>
              <div style={{ fontSize: 14, lineHeight: 1.55, color: 'var(--link-3)', flex: 1 }}>
                {point.body}
              </div>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 24 }}>
          <Link href="/whatsapp-gdpr" className="lbtn lbtn-outline">
            {t.checklist} <Icon name="arrow" size={13} />
          </Link>
        </div>
      </div>
    </section>
  );
}

// ─── Pricing ─────────────────────────────────────────────
// Names and prices are the same in every language; the rest is in copy.ts, in this order.
const PLANS = [
  { name: 'Starter', monthly: 29, annual: 290, featured: false, sales: false },
  { name: 'Growth', monthly: 69, annual: 690, featured: true, sales: false },
  { name: 'Pro', monthly: 169, annual: 1690, featured: false, sales: true },
];

function Pricing() {
  const { copy, locale } = useCopy();
  const t = copy.pricing;
  const [yearly, setYearly] = useState(false);
  return (
    <section id="pricing" className="lsection">
      <div className="lcontainer">
        <div className="lsection-head lsection-head-nb">
          <div>
            <SectionMeta>{t.eyebrow}</SectionMeta>
            <h2 className="lh-section">
              <Emphasised parts={t.title} />
            </h2>
          </div>
          <div>
            <div className="lprice-toggle">
              <button className={!yearly ? 'on' : ''} onClick={() => setYearly(false)}>
                {t.monthly}
              </button>
              <button className={yearly ? 'on' : ''} onClick={() => setYearly(true)}>
                {t.annual}{' '}
                <span
                  style={{
                    fontFamily: 'var(--font-mono, monospace)',
                    fontSize: '10.5px',
                    color: 'var(--laccent-ink)',
                    marginLeft: 4,
                  }}
                >
                  {t.annualSaving}
                </span>
              </button>
            </div>
          </div>
        </div>
        <div className="lprice-grid">
          {PLANS.map((p, i) => (
            <div
              key={p.name}
              className={`lprice-col${p.featured ? ' featured' : ''}`}
              style={p.featured ? { position: 'relative' } : undefined}
            >
              {p.featured && (
                <div
                  style={{
                    position: 'absolute',
                    top: 18,
                    right: 18,
                    fontFamily: 'var(--font-mono, monospace)',
                    fontSize: 10,
                    color: 'var(--laccent-ink)',
                    background: 'var(--laccent-soft)',
                    padding: '3px 8px',
                    borderRadius: 999,
                    letterSpacing: '0.03em',
                  }}
                >
                  {t.recommended}
                </div>
              )}
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  fontFamily: 'var(--font-mono, monospace)',
                  letterSpacing: '0.02em',
                  color: 'var(--link-3)',
                  textTransform: 'uppercase',
                }}
              >
                {p.name}
              </div>
              <div style={{ fontSize: 13, color: 'var(--link-3)', lineHeight: 1.5, minHeight: 38 }}>
                {t.plans[i].desc}
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                <span
                  style={{ fontSize: 42, fontWeight: 500, letterSpacing: '-0.03em', lineHeight: 1 }}
                >
                  {money(copy, yearly ? p.annual : p.monthly)}
                </span>
                <span style={{ fontSize: 13, color: 'var(--link-3)' }}>
                  / {yearly ? t.perYear : t.perMonth}
                </span>
              </div>
              <ul className="lprice-features">
                {t.plans[i].features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              {p.sales ? (
                <Link
                  href={publicPath('/contact', locale)}
                  className={`lbtn ${p.featured ? 'lbtn-primary' : 'lbtn-outline'}`}
                  style={{ marginTop: 8 }}
                >
                  {t.talkToSales} <Icon name="arrow" size={13} />
                </Link>
              ) : (
                <InstallButton
                  className={`lbtn ${p.featured ? 'lbtn-primary' : 'lbtn-outline'}`}
                  style={{ marginTop: 8 }}
                />
              )}
            </div>
          ))}
        </div>
        <p style={{ marginTop: 24, fontSize: 13, color: 'var(--link-3)', textAlign: 'center' }}>
          {t.breakEven[0]}
          <strong style={{ color: 'var(--link)' }}>{t.breakEven[1]}</strong>
          {t.breakEven[2]}
          <br />
          {t.quota}
        </p>
      </div>
    </section>
  );
}

// ─── ROI Calculator ──────────────────────────────────────
const money = (copy: LandingCopy, amount: number) =>
  copy.money.replace('{n}', Math.round(amount).toLocaleString(copy.numberLocale));

function ROICalc() {
  const { copy } = useCopy();
  const t = copy.roi;
  const [orders, setOrders] = useState(800);
  const [aov, setAov] = useState(75);
  const [returnRate, setReturnRate] = useState(15);

  const baseReturns = orders * (returnRate / 100);
  const savedReturnRevenue = baseReturns * 0.32 * aov;
  const repeatLift = orders * 0.14 * aov * 0.35;
  const supportSavings = ((orders * 0.12 * 0.65 * 7) / 60) * 38;
  const total = savedReturnRevenue + repeatLift + supportSavings;
  const roi = total / 69;

  return (
    <section id="roi" className="lsection">
      <div className="lcontainer">
        <div className="lsection-head lsection-head-nb">
          <div>
            <SectionMeta>{t.eyebrow}</SectionMeta>
            <h2 className="lh-section">
              <Emphasised parts={t.title} />
            </h2>
          </div>
          <p className="llead">{t.lead}</p>
        </div>
        <div
          className="lroi-grid"
          style={{
            border: '1px solid var(--lline)',
            borderRadius: 14,
            background: 'var(--lbg)',
            overflow: 'hidden',
          }}
        >
          <div
            className="lroi-panel"
            style={{
              padding: 36,
              borderRight: '1px solid var(--lline)',
              display: 'flex',
              flexDirection: 'column',
              gap: 22,
            }}
          >
            {[
              {
                label: t.orders,
                val: orders.toLocaleString(copy.numberLocale),
                min: 100,
                max: 10000,
                step: 50,
                value: orders,
                set: setOrders,
                unit: '',
              },
              {
                label: t.orderValue,
                val: money(copy, aov),
                min: 15,
                max: 400,
                step: 5,
                value: aov,
                set: setAov,
                unit: '',
              },
              {
                label: t.returnRate,
                val: t.percent.replace('{n}', String(returnRate)),
                min: 2,
                max: 40,
                step: 1,
                value: returnRate,
                set: setReturnRate,
                unit: '',
              },
            ].map((f) => (
              <div key={f.label} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 13,
                    color: 'var(--link-2)',
                  }}
                >
                  {f.label}
                  <span
                    style={{
                      fontFamily: 'var(--font-mono, monospace)',
                      fontSize: 13,
                      color: 'var(--link)',
                      background: 'var(--lbg-elev)',
                      padding: '3px 10px',
                      borderRadius: 6,
                      border: '1px solid var(--lline)',
                    }}
                  >
                    {f.val}
                  </span>
                </label>
                <input
                  className="lroi-slider"
                  type="range"
                  min={f.min}
                  max={f.max}
                  step={f.step}
                  value={f.value}
                  onChange={(e) => f.set(+e.target.value)}
                />
              </div>
            ))}
            <div
              style={{
                marginTop: 12,
                fontSize: 12,
                color: 'var(--link-3)',
                lineHeight: 1.55,
                fontFamily: 'var(--font-mono, monospace)',
              }}
            >
              {t.assumptions}
            </div>
          </div>
          <div
            className="lroi-panel"
            style={{
              padding: 36,
              background: 'var(--lbg-elev)',
              display: 'flex',
              flexDirection: 'column',
              gap: 24,
            }}
          >
            <div
              style={{
                fontFamily: 'var(--font-mono, monospace)',
                fontSize: 11,
                color: 'var(--link-3)',
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
              }}
            >
              {t.resultLabel}
            </div>
            <div className="lroi-result">{money(copy, total)}</div>
            <div style={{ fontSize: 13.5, color: 'var(--link-2)', lineHeight: 1.5 }}>
              {t.result[0]}
              <strong style={{ color: 'var(--link)' }}>
                {t.result[1].replace(
                  '{n}',
                  roi.toLocaleString(copy.numberLocale, {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  })
                )}
              </strong>
              {t.result[2]}
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                marginTop: 6,
                borderTop: '1px solid var(--lline)',
                paddingTop: 18,
              }}
            >
              {[
                { k: t.savedReturns, v: money(copy, savedReturnRevenue) },
                { k: t.repeatLift, v: money(copy, repeatLift) },
                { k: t.supportSaved, v: money(copy, supportSavings) },
                { k: t.total, v: money(copy, total), bold: true },
              ].map((row, i) => (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontFamily: 'var(--font-mono, monospace)',
                    fontSize: 12,
                    ...(row.bold
                      ? { paddingTop: 8, borderTop: '1px solid var(--lline)', fontWeight: 500 }
                      : {}),
                  }}
                >
                  <span style={{ color: 'var(--link-3)' }}>{row.k}</span>
                  <span style={{ color: 'var(--link)' }}>{row.v}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ─── FAQ ─────────────────────────────────────────────────
function FAQ() {
  const t = useCopy().copy.faq;
  const [open, setOpen] = useState<number>(0);
  return (
    <section id="faq" className="lsection">
      <div className="lcontainer">
        <SectionMeta>{t.eyebrow}</SectionMeta>
        <div className="lfaq-grid">
          <div>
            <h2 className="lh-section" style={{ fontSize: 'clamp(24px, 3vw, 32px)' }}>
              {t.title}
            </h2>
            <p style={{ fontSize: 14, color: 'var(--link-3)', marginTop: 16, maxWidth: 320 }}>
              {t.more}{' '}
              <a
                href="mailto:recete@recete.co.uk"
                style={{
                  color: 'var(--link)',
                  textDecoration: 'underline',
                  textUnderlineOffset: 3,
                }}
              >
                recete@recete.co.uk
              </a>
            </p>
          </div>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              borderTop: '1px solid var(--lline)',
            }}
          >
            {t.items.map((f, i) => (
              <div key={i} className={`lfaq-item${open === i ? ' open' : ''}`}>
                <button className="lfaq-q" onClick={() => setOpen(open === i ? -1 : i)}>
                  <span>{f.q}</span>
                  <span className="lfaq-icon">+</span>
                </button>
                <div className="lfaq-a">
                  <Rich text={f.a} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// ─── Final CTA ───────────────────────────────────────────
function FinalCTA() {
  const { copy, locale } = useCopy();
  const t = copy.cta;
  return (
    <section className="lfinalcta" style={{ textAlign: 'center', position: 'relative' }}>
      <div
        className="lcontainer"
        style={{
          maxWidth: 680,
          margin: '0 auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 24,
        }}
      >
        <div className="leyebrow">
          <span className="ldot" />
          <span>{t.eyebrow}</span>
        </div>
        <h2
          className="lcta-title"
          style={{
            fontSize: 'clamp(36px, 5vw, 52px)',
            letterSpacing: '-0.035em',
            lineHeight: 1.05,
            fontWeight: 500,
            margin: 0,
          }}
        >
          <Emphasised parts={t.title} />
        </h2>
        <p className="llead" style={{ textAlign: 'center' }}>
          {t.lead}
        </p>
        <div className="lfinalcta-btns" style={{ marginTop: 8 }}>
          <InstallButton className="lbtn lbtn-primary lbtn-lg" />
          <Link href={publicPath('/contact', locale)} className="lbtn lbtn-outline lbtn-lg">
            {t.contact}
          </Link>
        </div>
        <div
          style={{
            fontFamily: 'var(--font-mono, monospace)',
            fontSize: 11,
            color: 'var(--link-3)',
            marginTop: 4,
          }}
        >
          {t.note}
        </div>
      </div>
    </section>
  );
}

// ─── Footer ──────────────────────────────────────────────
function LandingFooter() {
  const { copy, locale } = useCopy();
  const t = copy.footer;
  return (
    <footer
      className="lfooter-wrap"
      style={{ borderTop: '1px solid var(--lline)', background: 'var(--lbg)' }}
    >
      <div className="lcontainer">
        <div className="lfooter-grid">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div className="lnav-logo-mark">R</div>
              <span style={{ fontWeight: 600, fontSize: 15 }}>Recete</span>
            </div>
            <p
              style={{
                fontSize: 13.5,
                color: 'var(--link-3)',
                maxWidth: 280,
                margin: '12px 0 0',
                lineHeight: 1.55,
              }}
            >
              {t.about}
            </p>
            <div
              style={{
                marginTop: 20,
                fontSize: 12,
                color: 'var(--link-3)',
                fontFamily: 'var(--font-mono, monospace)',
                lineHeight: 1.6,
              }}
            >
              RECETE LTD · Co. № 17082027
              <br />
              71-75 Shelton Street, London WC2H 9JQ
              <br />
              <a href="mailto:recete@recete.co.uk" style={{ color: 'inherit' }}>
                recete@recete.co.uk
              </a>{' '}
              · +44 7915 922506
            </div>
          </div>
          <div className="lfooter-col">
            <h4>{t.product}</h4>
            <ul>
              {t.productLinks.map((l) => (
                <li key={l.href}>
                  <a href={l.href}>{l.label}</a>
                </li>
              ))}
            </ul>
          </div>
          <div className="lfooter-col">
            <h4>{t.company}</h4>
            <ul>
              {t.companyLinks.map((l) => (
                <li key={l.href}>
                  <Link href={publicPath(l.href, locale)}>{l.label}</Link>
                </li>
              ))}
              <li>
                <LanguageSwitch path="/" locale={locale} />
              </li>
            </ul>
          </div>
          <div className="lfooter-col">
            <h4>{t.legal}</h4>
            <ul>
              {t.legalLinks.map((l) => (
                <li key={l.href}>
                  <Link href={l.href}>{l.label}</Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div
          className="lfooter-bottom"
          style={{
            paddingTop: 24,
            borderTop: '1px solid var(--lline)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            fontFamily: 'var(--font-mono, monospace)',
            fontSize: 11,
            color: 'var(--link-3)',
          }}
        >
          <div>{t.copyright}</div>
          <div className="lfooter-badges" style={{ display: 'flex', gap: 12 }}>
            {['GDPR', 'Shopify Partner'].map((b) => (
              <span
                key={b}
                style={{
                  border: '1px solid var(--lline)',
                  padding: '4px 8px',
                  borderRadius: 999,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    background: 'var(--laccent)',
                    borderRadius: 999,
                    display: 'inline-block',
                  }}
                />
                {b}
              </span>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}

// ─── Main LandingPage ────────────────────────────────────
export function LandingPage({ copy, locale }: { copy: LandingCopy; locale: string }) {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));

  return (
    <CopyContext.Provider value={{ copy, locale }}>
      <div className="landing" data-theme={theme}>
        <NavBar theme={theme} onToggleTheme={toggleTheme} />
        <Hero />
        <ProofBar />
        <HowItWorks />
        <Features />
        <Demo />
        <Consent />
        <Pricing />
        <ROICalc />
        <FAQ />
        <FinalCTA />
        <LandingFooter />
      </div>
    </CopyContext.Provider>
  );
}
