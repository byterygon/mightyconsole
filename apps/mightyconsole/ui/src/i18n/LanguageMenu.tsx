// The sign-in page's language menu (DOC-26 §3.6, OQ 8): the same three choices as Settings →
// Language, under the card. It changes this browser only; the account's language is set in
// Settings, after sign-in.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, SelectItem } from "@/components/ui/select";
import { chooseLanguage } from "./account";
import { i18n } from "./i18n";
import { LANGUAGE_NAMES, type LanguagePreference, readPreference, systemLanguage } from "./language";

export function LanguageMenu() {
  const { t } = useTranslation("settings");
  const [choice, setChoice] = useState<LanguagePreference>(readPreference);
  const items: { value: LanguagePreference; label: string }[] = [
    { value: "system", label: t(($) => $.language.system, { language: LANGUAGE_NAMES[systemLanguage()] }) },
    { value: "en", label: LANGUAGE_NAMES.en },
    { value: "vi", label: LANGUAGE_NAMES.vi },
  ];
  return (
    <Select<LanguagePreference>
      aria-label={t(($) => $.language.label)}
      size="small"
      appearance="filled-lighter"
      items={items}
      value={choice}
      onValueChange={(next) => {
        if (!next) return;
        setChoice(next);
        void chooseLanguage(i18n, next);
      }}
      className="w-auto"
    >
      {items.map((item) => (
        <SelectItem key={item.value} value={item.value} {...(item.value === "system" ? {} : { lang: item.value })}>
          {item.label}
        </SelectItem>
      ))}
    </Select>
  );
}
