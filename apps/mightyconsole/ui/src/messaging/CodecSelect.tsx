// The codec selects of a message view (Mightyconsole spec §5.2 "Override"): Auto plus every codec,
// for the key and the value; the choice goes into the stream's `decode` and stays with the tab.
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectItem } from "@/components/ui/select";
import type { CodecChoice, CodecId } from "@/gen/api";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

/** The codecs; a format's name is the same in every language, Auto and UTF-8 text are words (codecLabel). */
export const CODECS: readonly { id: CodecId | "auto"; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "utf8", label: "UTF-8 text" },
  { id: "json", label: "JSON" },
  { id: "hex", label: "Hex" },
  { id: "base64", label: "Base64" },
  { id: "msgpack", label: "MessagePack" },
  { id: "cbor", label: "CBOR" },
  { id: "avro", label: "Avro" },
  { id: "protobuf", label: "Protobuf" },
  { id: "jsonschema", label: "JSON Schema" },
];

/** A codec's name as the selects show it. */
export function codecLabel(t: TFunction<"messaging">, codec: { id: CodecId | "auto"; label: string }): string {
  switch (codec.id) {
    case "auto":
      return t(($) => $.codec.auto);
    case "utf8":
      return t(($) => $.codec.utf8);
    default:
      return codec.label;
  }
}

export function CodecSelect({ label, value, onChange }: { label: string; value: CodecChoice; onChange(choice: CodecChoice): void }) {
  const { t } = useTranslation("messaging");
  const current = (value.codec ?? "auto") as CodecId | "auto";
  return (
    <Field className="w-auto">
      <FieldLabel>{label}</FieldLabel>
      <Select<CodecId | "auto">
        size="small"
        items={CODECS.map((c) => ({ value: c.id, label: codecLabel(t, c) }))}
        value={current}
        onValueChange={(next) => onChange({ ...value, codec: (next ?? "auto") as NonNullable<CodecChoice["codec"]> })}
      >
        {CODECS.map((c) => (
          <SelectItem key={c.id} value={c.id}>
            {codecLabel(t, c)}
          </SelectItem>
        ))}
      </Select>
    </Field>
  );
}
