// The form of a map source (DOC-33 §8; mockup databases-v02, ms-*): the address (a MapLibre style, a
// TileJSON or an XYZ template), then closed sections: the origins it may also ask, the request
// headers (a write-only secret), TLS and the attribution. The name, Reached from and the owner are
// the shell's.
import { useTranslation } from "react-i18next";
import { FormSection, HintLabel, Required } from "@/app/form-parts";
import { SecretControl } from "@/app/secret-control";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Field, FieldDescription, FieldError, FieldItem, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { i18n } from "@/i18n/i18n";
import { Globe } from "@/lib/icons";
import type { ConnectionFormProps, ToolSources } from "../types";
import { isMapSource, originsOf, profile } from "./map-source";

const PEM_CERTIFICATE = "-----BEGIN CERTIFICATE-----";
const PLACEHOLDER = { style: "https://tiles.example.internal/styles/basic/style.json", tilejson: "https://tiles.example.internal/data/osm.json", xyz: "https://tiles.example.internal/osm/{z}/{x}/{y}.pbf" };
const str = (value: unknown): string => (typeof value === "string" ? value : "");

function MapSourceForm({ fields, secrets, storedSecrets, errors, onFields, onSecrets, disabled }: ConnectionFormProps) {
  const { t } = useTranslation("db");
  const error = (key: string) => (errors[key] ? <FieldError match>{errors[key]}</FieldError> : null);
  const address = fields["address"] === "tilejson" || fields["address"] === "xyz" ? fields["address"] : "style";
  const url = str(fields["url"]);
  const origins = originsOf(fields);
  const tls = (fields["tls"] ?? {}) as Record<string, unknown>;
  const setTls = (patch: Record<string, unknown>) => onFields({ tls: { ...tls, ...patch } });
  const https = [url, ...origins].some((o) => /^\s*https:/i.test(o));
  const given = (key: string) => str(secrets[key]) !== "" || storedSecrets.has(key);
  const more = origins.filter((o) => o.trim() !== "");
  const kinds = { vector: t(($) => $.mapSource.vector), raster: t(($) => $.mapSource.raster) };
  const view = (fields["view"] ?? {}) as Record<string, number | undefined>;
  const setView = (key: string, value: number | null) => {
    const next = { ...view, [key]: value ?? undefined };
    onFields({ view: Object.values(next).some((v) => v !== undefined) ? next : null });
  };
  const place = (key: "lng" | "lat" | "zoom", label: string, most: number) => (
    <Field className="w-field" invalid={errors["view"] !== undefined}>
      <FieldLabel>{label}</FieldLabel>
      <NumberInput aria-label={label} value={view[key] ?? null} min={key === "zoom" ? 0 : -most} max={most} step="any" format={{ maximumFractionDigits: 6 }} onValueChange={(v) => setView(key, v)} disabled={disabled} />
    </Field>
  );
  const zoom = (key: "minZoom" | "maxZoom", label: string) => (
    <Field className="w-field" invalid={errors[key] !== undefined}>
      <FieldLabel>{label}</FieldLabel>
      <NumberInput aria-label={label} value={typeof fields[key] === "number" ? fields[key] : null} min={0} max={24} onValueChange={(v) => onFields({ [key]: v ?? undefined })} disabled={disabled} />
      {error(key)}
    </Field>
  );
  return (
    <>
      <Field>
        <FieldLabel>{t(($) => $.mapSource.address)}</FieldLabel>
        <RadioGroup aria-label={t(($) => $.mapSource.address)} value={address} onValueChange={(v) => onFields({ address: v })} disabled={disabled}>
          <FieldItem>
            <FieldLabel>
              <RadioGroupItem value="style" /> {t(($) => $.mapSource.style)}
            </FieldLabel>
          </FieldItem>
          <FieldItem>
            <FieldLabel>
              <RadioGroupItem value="tilejson" /> {t(($) => $.mapSource.tilejson)}
            </FieldLabel>
          </FieldItem>
          <FieldItem>
            <FieldLabel>
              <RadioGroupItem value="xyz" /> {t(($) => $.mapSource.xyz)}
            </FieldLabel>
          </FieldItem>
        </RadioGroup>
      </Field>
      <Field invalid={errors["url"] !== undefined}>
        <HintLabel hint={address === "style" ? t(($) => $.mapSource.styleHint) : address === "tilejson" ? t(($) => $.mapSource.tilejsonHint) : t(($) => $.mapSource.xyzHint)}>
          {t(($) => $.mapSource.url)}
          <Required />
        </HintLabel>
        <Input className="font-mono" value={url} onValueChange={(v) => onFields({ url: v })} placeholder={PLACEHOLDER[address]} disabled={disabled} autoComplete="off" spellCheck={false} required />
        {error("url")}
      </Field>
      {/^\s*http:/i.test(url) ? (
        <Alert intent="warning">
          <AlertTitle>{t(($) => $.form.unencryptedTitle)}</AlertTitle>
          <AlertDescription>{t(($) => $.mapSource.unencrypted)}</AlertDescription>
        </Alert>
      ) : null}
      {address === "xyz" ? (
        <>
          <Field>
            <FieldLabel>{t(($) => $.mapSource.tiles)}</FieldLabel>
            <Select aria-label={t(($) => $.mapSource.tiles)} items={kinds} value={str(fields["tiles"])} onValueChange={(v) => v !== null && onFields({ tiles: v, tileSize: v === "raster" ? 256 : 512 })} disabled={disabled}>
              <SelectItem value="vector">{kinds.vector}</SelectItem>
              <SelectItem value="raster">{kinds.raster}</SelectItem>
            </Select>
          </Field>
          {fields["tiles"] === "raster" ? (
            <Field>
              <HintLabel hint={t(($) => $.mapSource.tileSizeHint)}>{t(($) => $.mapSource.tileSize)}</HintLabel>
              <Select aria-label={t(($) => $.mapSource.tileSize)} items={{ "256": "256", "512": "512", "1024": "1024" }} value={String(fields["tileSize"])} onValueChange={(v) => v !== null && onFields({ tileSize: Number(v) })} disabled={disabled}>
                {["256", "512", "1024"].map((n) => (
                  <SelectItem key={n} value={n}>
                    {n}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          ) : null}
          <div className="flex flex-wrap gap-inline-md">
            {zoom("minZoom", t(($) => $.mapSource.minZoom))}
            {zoom("maxZoom", t(($) => $.mapSource.maxZoom))}
          </div>
        </>
      ) : null}
      <FormSection title={t(($) => $.mapSource.origins)} changed={more.length > 0} invalid={errors["origins"] !== undefined} summary={more.join(", ")}>
        <Field invalid={errors["origins"] !== undefined}>
          <HintLabel hint={t(($) => $.mapSource.originsHint)}>{t(($) => $.mapSource.origins)}</HintLabel>
          <Textarea className="font-mono" value={origins.join("\n")} onValueChange={(v) => onFields({ origins: v === "" ? [] : v.split("\n") })} rows={3} spellCheck={false} placeholder="https://fonts.example.internal" disabled={disabled} />
          <FieldDescription>{t(($) => $.mapSource.perLine)}</FieldDescription>
          {error("origins")}
        </Field>
      </FormSection>
      <FormSection title={t(($) => $.mapSource.headers)} changed={given("headerLines")} invalid={errors["headerLines"] !== undefined}>
        <Field invalid={errors["headerLines"] !== undefined}>
          <HintLabel hint={t(($) => $.mapSource.headersHint)}>{t(($) => $.mapSource.headers)}</HintLabel>
          <SecretControl secretKey="headerLines" noun={t(($) => $.mapSource.headersNoun)} multiline rows={3} value={str(secrets["headerLines"])} onValueChange={(v) => onSecrets({ headerLines: v })} placeholder="Authorization: Bearer …" disabled={disabled} />
          <FieldDescription>{t(($) => $.mapSource.perLine)}</FieldDescription>
          {error("headerLines")}
        </Field>
      </FormSection>
      {https ? (
        <FormSection title={t(($) => $.form.sectionTls)} changed={["caPem", "serverName", "clientCertPem"].some((k) => str(tls[k]).trim() !== "") || given("clientKeyPem")} invalid={["tls.clientKeyPem", "tls.clientCertPem"].some((k) => errors[k] !== undefined)}>
          <Field>
            <HintLabel hint={t(($) => $.form.caHint)}>{t(($) => $.form.ca)}</HintLabel>
            <Textarea className="font-mono" value={str(tls["caPem"])} onValueChange={(caPem) => setTls({ caPem })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
          </Field>
          <Field>
            <HintLabel hint={t(($) => $.form.serverNameHint)}>{t(($) => $.form.serverName)}</HintLabel>
            <Input className="font-mono" value={str(tls["serverName"])} onValueChange={(serverName) => setTls({ serverName })} placeholder={t(($) => $.form.serverNamePlaceholder)} disabled={disabled} autoComplete="off" spellCheck={false} />
          </Field>
          <Field invalid={errors["tls.clientCertPem"] !== undefined}>
            <HintLabel hint={t(($) => $.form.clientCertHint)}>{t(($) => $.form.clientCert)}</HintLabel>
            <Textarea className="font-mono" value={str(tls["clientCertPem"])} onValueChange={(clientCertPem) => setTls({ clientCertPem })} rows={3} spellCheck={false} placeholder={PEM_CERTIFICATE} disabled={disabled} />
            {error("tls.clientCertPem")}
          </Field>
          <Field invalid={errors["tls.clientKeyPem"] !== undefined}>
            <FieldLabel>{t(($) => $.form.clientKey)}</FieldLabel>
            <SecretControl secretKey="clientKeyPem" noun={t(($) => $.form.clientKeyNoun)} multiline rows={3} value={str(secrets["clientKeyPem"])} onValueChange={(v) => onSecrets({ clientKeyPem: v })} placeholder={t(($) => $.form.notSet)} disabled={disabled} />
            {error("tls.clientKeyPem")}
          </Field>
        </FormSection>
      ) : null}
      <FormSection title={t(($) => $.mapSource.view)} changed={Object.values(view).some((v) => v !== undefined)} invalid={errors["view"] !== undefined}>
        <p className="text-body-1 text-fg-muted">{t(($) => $.mapSource.viewHint)}</p>
        <div className="flex flex-wrap gap-inline-md">
          {place("lng", t(($) => $.mapSource.lng), 180)}
          {place("lat", t(($) => $.mapSource.lat), 85)}
          {place("zoom", t(($) => $.mapSource.zoom), 24)}
        </div>
        {errors["view"] ? (
          <Field invalid>
            <FieldError match>{errors["view"]}</FieldError>
          </Field>
        ) : null}
      </FormSection>
      <FormSection title={t(($) => $.mapSource.attribution)} changed={str(fields["attribution"]).trim() !== ""} summary={str(fields["attribution"])}>
        <Field>
          <HintLabel hint={t(($) => $.mapSource.attributionHint)}>{t(($) => $.mapSource.attribution)}</HintLabel>
          <Input value={str(fields["attribution"])} onValueChange={(attribution) => onFields({ attribution })} disabled={disabled} maxLength={300} />
        </Field>
      </FormSection>
    </>
  );
}

const say = (key: "group" | "add" | "lead" | "works") => i18n.t(($) => $.mapSource[key], { ns: "db" });

export const mapSources: ToolSources = {
  is: isMapSource,
  icon: Globe,
  get group() {
    return say("group");
  },
  get add() {
    return say("add");
  },
  get lead() {
    return say("lead");
  },
  get works() {
    return say("works");
  },
  profile,
  ConnectionForm: MapSourceForm,
};
