import './loading-status.css';

export function LoadingStatus({ children = 'Carregando…' }: { children?: string }) {
  return (
    <p className="loading-status" role="status">
      <span className="loading-status-spinner" aria-hidden="true" />
      {children}
    </p>
  );
}
