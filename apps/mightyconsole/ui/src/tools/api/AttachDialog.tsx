// Attach a request to another endpoint (DOC-30 §3.5 rule 3, mockup c-notin): a request the spec no
// longer has is kept as it was; the person picks the endpoint it belongs to now and its values
// move across by field name.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ApiEndpoint } from "@/gen/api";

interface Choice {
  value: string;
  label: string;
}

export function AttachDialog({ open, onOpenChange, endpoints, busy, onAttach }: { open: boolean; onOpenChange: (open: boolean) => void; endpoints: readonly ApiEndpoint[]; busy: boolean; onAttach: (key: string) => void }) {
  const { t } = useTranslation("api");
  const [picked, setPicked] = useState<Choice | null>(null);
  const items: Choice[] = endpoints.map((e) => ({ value: e.key, label: `${e.method} ${e.path}` }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.attach.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.attach.line)}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Combobox<Choice> items={items} value={picked} onValueChange={setPicked} aria-label={t(($) => $.attach.endpoint)} placeholder={t(($) => $.attach.endpoint)} className="font-mono">
            {(item: Choice) => (
              <ComboboxItem key={item.value} value={item}>
                {item.label}
              </ComboboxItem>
            )}
          </Combobox>
        </DialogBody>
        <DialogFooter>
          <Button appearance="subtle" onClick={() => onOpenChange(false)}>
            {t(($) => $.auth.cancel)}
          </Button>
          <Button appearance="primary" disabled={!picked} loading={busy} onClick={() => picked && onAttach(picked.value)}>
            {t(($) => $.attach.submit)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
