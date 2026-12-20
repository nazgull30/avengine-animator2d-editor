import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, CircleHelp, Lightbulb, Search, X } from "lucide-react";
import { resolveShortcut } from "../shortcuts";
import "./help.css";

type Section = {
  title: string;
  paragraphs?: string[];
  steps?: string[];
  tips?: string[];
  image?: string;
  caption?: string;
};
type Chapter = {
  id: string;
  title: string;
  summary: string;
  sections: Section[];
};
const files = import.meta.glob<Chapter[]>("./topics/*.json", {
  eager: true,
  import: "default",
});
const chapters = Object.keys(files)
  .sort()
  .flatMap((file) => files[file]);
const ids = new Set<string>();
for (const { id, sections } of chapters) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || ids.has(id))
    throw Error(`Invalid Help id ${id}`);
  ids.add(id);
  for (const { image } of sections) {
    if (image && !/^[\w.-]+\.(png|webp|jpe?g)$/i.test(image))
      throw Error(`Invalid Help image ${image}`);
  }
}

const translations = new Map(
  Object.values(
    import.meta.glob<Chapter[]>("./ru/*.json", {
      eager: true,
      import: "default",
    }),
  )
    .flat()
    .map((chapter) => [chapter.id, chapter]),
);
const russian = chapters.map((chapter) => {
  const translated = translations.get(chapter.id);
  if (!translated) return chapter;
  return {
    ...translated,
    sections: chapter.sections.map((source, i) => {
      const section = translated.sections[i] ?? source;
      return {
        ...section,
        image: source.image,
        caption: section.caption ?? source.caption,
      };
    }),
  };
});

type Language = "en" | "ru";
const languageKey = "avengine.animator.help.language";
function initialLanguage(): Language {
  try {
    return localStorage.getItem(languageKey) === "ru" ? "ru" : "en";
  } catch {
    return "en";
  }
}

export const Help = memo(function Help({
  pause,
  onOpenOrbit,
}: {
  pause: () => void;
  onOpenOrbit?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const reader = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const [selected, select] = useState(chapters[0]?.id);
  const [language, setLanguage] = useState(initialLanguage);
  const ru = language === "ru";
  const anchor = useRef<{ index: number; top: number } | null>(null);
  const jumped = useRef<HTMLHeadingElement | null>(null);
  useLayoutEffect(() => {
    document.documentElement.dataset.helpLanguage = language;
    const area = reader.current;
    if (area && anchor.current) {
      const heading = area.querySelectorAll("h2")[anchor.current.index];
      if (heading)
        area.scrollTop +=
          heading.getBoundingClientRect().top - anchor.current.top;
      anchor.current = null;
    }
  }, [language]);
  function changeLanguage(next: Language) {
    if (next === language) return;
    const area = reader.current!;
    const bounds = area.getBoundingClientRect();
    // A jump near the end may leave multiple headings in view. Prefer its
    // target until it scrolls out of sight, then follow the reading position.
    for (const [index, heading] of area.querySelectorAll("h2").entries()) {
      const { top, bottom } = heading.getBoundingClientRect();
      if (
        heading === jumped.current &&
        top >= bounds.top &&
        bottom <= bounds.bottom
      ) {
        anchor.current = { index, top };
        break;
      }
      if (top <= bounds.top + 25) anchor.current = { index, top };
    }
    setLanguage(next);
    document.documentElement.dataset.helpLanguage = next;
    try {
      localStorage.setItem(languageKey, next);
    } catch {
      // The current tab still works without persistent storage.
    }
    window.dispatchEvent(
      new CustomEvent("animator-help-language", { detail: next }),
    );
  }
  const term = query.trim();
  const pattern = new RegExp(
    `(${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
    "i",
  );
  const mark = (text: string) =>
    !term
      ? text
      : text
          .split(pattern)
          .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
  const plain = (text: string) => text.replace(/\*\*|`/g, "");
  const matches = (text: string) => pattern.test(plain(text));
  const highlight = (text: string) => {
    // Match phrases across emphasis boundaries as a single visible string.
    if (term && matches(text)) return mark(plain(text));
    return text.split(/(\*\*.+?\*\*|`.+?`)/).map((part, i) => {
      if (i % 2 === 0) return part;
      return part.startsWith("`") ? (
        <code key={i}>{part.slice(1, -1)}</code>
      ) : (
        <strong key={i}>{part.slice(2, -2)}</strong>
      );
    });
  };
  const sectionMatches = (s: Section) =>
    [
      s.title,
      ...(s.paragraphs ?? []),
      ...(s.steps ?? []),
      ...(s.tips ?? []),
      s.caption ?? "",
    ].some(matches);
  // Search both editions so a switch cannot remove the current result.
  const results = chapters.flatMap((english, index) => {
    const translated = russian[index];
    const chapter = ru ? translated : english;
    const hits = term
      ? chapter.sections.filter(
          (_, i) =>
            sectionMatches(english.sections[i]) ||
            sectionMatches(translated.sections[i]),
        )
      : [];
    return !term ||
      hits.length ||
      [english, translated].some((c) => matches(c.title) || matches(c.summary))
      ? [{ chapter, index, hits }]
      : [];
  });
  const current =
    results.find(({ chapter }) => chapter.id === selected) ?? results[0];
  const chapter = current?.chapter;
  const jump = (target: Chapter, section?: Section) => {
    select(target.id);
    requestAnimationFrame(() => {
      const area = reader.current;
      if (!area) return;
      const heading =
        section &&
        area.querySelectorAll("h2")[target.sections.indexOf(section)];
      jumped.current = heading ?? null;
      if (heading) {
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: "start" });
      } else {
        area.scrollTop = 0;
        area.focus({ preventScroll: true });
      }
    });
  };
  function open() {
    pause();
    const active = document.activeElement;
    returnFocus.current = active instanceof HTMLElement && active !== document.body
      ? active
      : launcher.current;
    dialog.current!.showModal();
    search.current!.focus();
    search.current!.select();
  }
  function close() {
    const target = returnFocus.current;
    dialog.current!.close();
    // WebKit leaves focus on <body> when a modal dialog closes programmatically;
    // restore the launcher focus explicitly on every browser.
    if (target?.isConnected) target.focus({ preventScroll: true });
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (resolveShortcut(event) !== "help") return;
      event.preventDefault();
      if (!event.repeat && !document.querySelector("dialog[open]")) open();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  function filter(value: string) {
    jumped.current = null;
    setQuery(value);
    if (reader.current) reader.current.scrollTop = 0;
  }
  return (
    <>
      <button
        ref={launcher}
        className="helpLaunch"
        type="button"
        title="Help (F1)"
        aria-label="Help"
        aria-haspopup="dialog"
        onMouseDown={(e) => {
          if (document.activeElement?.matches("input, textarea, select"))
            e.preventDefault();
        }}
        onClick={open}
      >
        <CircleHelp size={20} />
      </button>
      <dialog
        ref={dialog}
        className="helpGuide"
        lang={language}
        aria-labelledby="helpTitle"
        onClose={() => {
          const target = returnFocus.current;
          returnFocus.current = null;
          if (target?.isConnected) target.focus({ preventScroll: true });
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "F1") e.preventDefault();
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
        }}
      >
        <div className="helpBar">
          <div id="helpTitle">
            <BookOpen size={20} /> Animator Help
          </div>
          <div className="helpLanguage" role="group" aria-label="Help language">
            <button
              lang="en"
              aria-pressed={!ru}
              onClick={() => changeLanguage("en")}
            >
              English
            </button>
            <button
              lang="ru"
              aria-pressed={ru}
              onClick={() => changeLanguage("ru")}
            >
              Русский
            </button>
          </div>
          <div className="helpSearch">
            <Search size={16} />
            <input
              ref={search}
              aria-label="Search Help"
              maxLength={256}
              placeholder={
                ru ? "Поиск по главам и шагам" : "Search chapters and steps"
              }
              value={query}
              onChange={(e) => filter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && chapter)
                  jump(chapter, current.hits[0]);
              }}
            />
            {query && (
              <button
                aria-label="Clear Help search"
                onClick={() => {
                  filter("");
                  search.current!.focus();
                }}
              >
                <X size={15} />
              </button>
            )}
          </div>
          <button
            aria-label="Close Help"
            title="Close Help (Esc)"
            onClick={close}
          >
            <X size={20} />
          </button>
        </div>
        <div className="helpList" role="navigation" aria-label="Chapters">
          <div className="helpLabel" role="status">
            {term ? (ru ? "Результаты" : "Matches") : ru ? "Главы" : "Chapters"}{" "}
            · {results.length}
          </div>
          {results.map(({ chapter: item, index, hits }) => (
            <div key={item.id}>
              <button
                aria-current={item === chapter ? "page" : undefined}
                onClick={() => jump(item)}
              >
                <span>{String(index + 1).padStart(2, "0")}</span>
                {highlight(item.title)}
              </button>
              {hits.map((section, i) => (
                <button
                  className="helpHit"
                  key={i}
                  onClick={() => jump(item, section)}
                >
                  {section.title}
                </button>
              ))}
            </div>
          ))}
        </div>
        <article ref={reader} tabIndex={0} aria-label="Help chapter">
          {chapter ? (
            <>
              <div className="helpLabel">
                {ru ? "Глава" : "Chapter"} {current.index + 1}{" "}
                {ru ? "из" : "of"} {chapters.length}
              </div>
              <h1>{highlight(chapter.title)}</h1>
              <p className="helpIntro">{highlight(chapter.summary)}</p>
              {chapter.id === "orbit" && onOpenOrbit && (
                <button
                  className="helpExample"
                  onClick={() => {
                    dialog.current!.close();
                    onOpenOrbit();
                  }}
                >
                  Open Orbit example
                </button>
              )}
              {chapter.sections.length > 1 && (
                <div
                  className="helpIndex"
                  role="navigation"
                  aria-label="In this chapter"
                >
                  {chapter.sections.map((s, i) => (
                    <button key={i} onClick={() => jump(chapter, s)}>
                      {highlight(s.title)}
                    </button>
                  ))}
                </div>
              )}
              {chapter.sections.map((s, i) => (
                <section key={i}>
                  <h2 tabIndex={-1}>{highlight(s.title)}</h2>
                  {s.paragraphs?.map((text, j) => (
                    <p key={j}>{highlight(text)}</p>
                  ))}
                  {s.steps?.length ? (
                    <ol>
                      {s.steps.map((text, j) => (
                        <li key={j}>{highlight(text)}</li>
                      ))}
                    </ol>
                  ) : null}
                  {s.image && (
                    <figure>
                      <img
                        src={`${import.meta.env.BASE_URL}help/${s.image}`}
                        alt={s.caption ? "" : s.title}
                        loading="lazy"
                      />
                      {s.caption && (
                        <figcaption>{highlight(s.caption)}</figcaption>
                      )}
                    </figure>
                  )}
                  {s.tips?.map((text, j) => (
                    <div key={j} className="helpTip">
                      <Lightbulb size={17} />
                      <div>{highlight(text)}</div>
                    </div>
                  ))}
                </section>
              ))}
            </>
          ) : (
            <>
              <h1>
                {term
                  ? ru
                    ? "Ничего не найдено"
                    : "No matching chapters"
                  : ru
                    ? "Нет доступных глав"
                    : "No chapters installed"}
              </h1>
              {term && (
                <p>
                  {ru
                    ? "Сократите запрос или очистите поле поиска."
                    : "Try a shorter phrase or clear your search."}
                </p>
              )}
            </>
          )}
        </article>
      </dialog>
    </>
  );
});
