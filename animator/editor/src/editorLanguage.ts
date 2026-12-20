import { useEffect, useState } from "react";
import { browserLanguage, subscribeLanguage } from "./renderer/choice";
import type { Language } from "./activity/types";

/** Follow the Help language toggle while the editor is open. */
export function useEditorLanguage(): Language {
  const [language, setLanguage] = useState<Language>(browserLanguage);
  useEffect(() => subscribeLanguage(setLanguage), []);
  return language;
}
