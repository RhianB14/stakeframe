import {
  createContext,
  useContext,
  useEffect,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';

type Sheet = { owner: string; hash: string; values: Record<string, unknown> };
const Filters = createContext<Sheet | null>(null);

// Keep searches out of the URL. Save only the history entry that opened
// a profile, so visiting a section normally still opens its default view.
export function TrialNavigation({ owner, children }: { owner: string; children: ReactNode }) {
  const [sheet] = useState<Sheet>(() => {
    const saved = history.state?.trialFilters;
    return saved?.owner === owner && saved.hash === location.hash
      ? saved
      : { owner, hash: location.hash, values: {} };
  });
  function remember(event: MouseEvent) {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    )
      return;
    const link = event.target.closest('a');
    if (
      !link?.hash.startsWith('#pm-bot-results?tipster=') ||
      link.hash === location.hash ||
      link.target
    )
      return;
    const target = link.hash;
    try {
      history.replaceState(
        { ...history.state, trialFilters: { ...sheet, hash: location.hash } },
        '',
      );
      window.addEventListener(
        'hashchange',
        () => {
          if (location.hash === target)
            history.replaceState({ ...history.state, trialOrigin: { owner, target } }, '');
        },
        { once: true, capture: true },
      );
    } catch {
      /* Native links keep working when history storage is disabled. */
    }
  }
  return (
    <Filters.Provider value={sheet}>
      <div className="tr-navigation" onClickCapture={remember}>
        {children}
      </div>
    </Filters.Provider>
  );
}
export function useTrialField<T>(name: string, initial: T | (() => T)) {
  const sheet = useContext(Filters);
  const state = useState<T>(() =>
    sheet && Object.hasOwn(sheet.values, name)
      ? (sheet.values[name] as T)
      : typeof initial === 'function'
        ? (initial as () => T)()
        : initial,
  );
  const [value] = state;
  useEffect(() => {
    if (sheet) sheet.values[name] = value;
  }, [name, sheet, value]);
  return state;
}
export function returnToTrial(event: MouseEvent, owner: string) {
  const origin = history.state?.trialOrigin;
  if (
    origin?.owner === owner &&
    origin.target === location.hash &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.altKey
  ) {
    event.preventDefault();
    history.back();
  }
}
