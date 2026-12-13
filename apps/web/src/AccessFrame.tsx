import type { ReactNode } from 'react';
import './product/central-tokens.css';

function Brand() {
  return (
    <a className="access-brand" href="/" aria-label="StakeFrame, início">
      <svg
        viewBox="0 0 24 24"
        width="28"
        height="28"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8 3H3v18h5M16 3h5v18h-5M8 16v-3m4 3V8m4 8V5" />
      </svg>
      StakeFrame
    </a>
  );
}

export function BootScreen({ label }: { label: string }) {
  return (
    <div className="sf-boot">
      <Brand />
      <p role="status">{label}</p>
    </div>
  );
}

// Abstract contour lines, deliberately independent of account data.
function Landscape() {
  return (
    <svg className="access-landscape" viewBox="0 0 620 190" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="access-curve">
          <stop stopColor="var(--sf-blue)" stopOpacity="0" />
          <stop offset=".24" stopColor="var(--sf-blue)" />
          <stop offset=".68" stopColor="var(--sf-tone)" />
          <stop offset=".87" stopColor="var(--sf-accent)" />
          <stop offset="1" stopColor="var(--sf-blue)" stopOpacity="0" />
        </linearGradient>
        <pattern id="access-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="var(--sf-tone)" opacity=".23" />
        </pattern>
      </defs>
      <rect width="620" height="182" fill="url(#access-grid)" />
      {Array.from({ length: 24 }, (_, i) => (
        <path
          key={i}
          stroke="url(#access-curve)"
          strokeWidth={i === 0 ? 2 : 1.1}
          opacity={1 - i / 27}
          d={`M0 ${105 + i * 2} C95 ${120 + i * 3},120 ${5 + i * 6},215 ${68 + i * 3} S330 ${166 - i * 3},408 ${76 + i * 2} S512 ${-10 + i * 8},620 ${48 + i * 4}`}
        />
      ))}
      <circle cx="408" cy="76" r="13" fill="var(--sf-tone)" opacity=".17" />
      <circle
        cx="408"
        cy="76"
        r="5"
        stroke="var(--sf-tone)"
        strokeWidth="2.5"
        fill="var(--sf-base)"
      />
    </svg>
  );
}

export function AccessFrame({
  title,
  connection,
  ready,
  release,
  children,
}: {
  title: string;
  connection: string;
  ready: boolean;
  release: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="access-shell">
      <header className="access-top">
        <Brand />
        <div role="status" className="access-connection" data-online={ready}>
          {connection}
        </div>
      </header>
      <main className="access-main">
        <div className="access-intro">
          <h1>
            Sua banca,
            <br />
            <span>em perspectiva.</span>
          </h1>
          <p>Acompanhe suas apostas, compare tipsters e confira o resultado depois das taxas.</p>
          <Landscape />
        </div>
        <section className="access-card" aria-labelledby="access-title">
          <div className="access-lock">
            <svg
              viewBox="0 0 24 24"
              width="23"
              height="23"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <rect x="4" y="10" width="16" height="12" rx="3" />
              <path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v2" />
            </svg>
          </div>
          <h2 id="access-title">{title}</h2>
          {children}
        </section>
      </main>
      <footer className="access-footer">
        <span>Stakeframe{release && release !== 'unversioned' ? ' · v' + release : ''}</span>
        <span>Acesso privado</span>
      </footer>
    </div>
  );
}
