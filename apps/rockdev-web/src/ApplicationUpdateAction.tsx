import { Alert, Button, ConfirmationDialog } from "@topomare/ui";

import { Download } from "lucide-react";
import { useState } from "react";
import { updateRockdevApplication } from "./application-update.js";
import { useLanguage } from "./language.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";

/** Keep manual recovery available even when a background update check fails. */
export function ApplicationUpdateAction() {
  const { t, tm } = useLanguage();
  const { online } = useRockdevOffline();
  const [open, setOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string>();
  const update = async () => {
    setUpdating(true);
    setError(undefined);
    try { await updateRockdevApplication(); }
    catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not update Rockdev.");
      setUpdating(false);
    }
  };
  return <>
    <Button icon={<Download size={16}/>} onClick={() => setOpen(true)}>{t("Update Rockdev")}</Button>
    <ConfirmationDialog open={open} title={t("Update Rockdev")} onDismiss={() => setOpen(false)} cancelLabel={t("Cancel")} confirm={{ label: t("Update Rockdev"), busy: updating, ...({ disabled: !online }), onPress: () => void update() }}>
      <p>{t("Save any unfinished edits before updating. Protected field drafts and downloaded maps will be kept.")}</p>
      {!online ? <Alert tone="info" withIcon title={t("Go online to update this page. Protected field drafts will be kept.")} /> : null}
      {error ? <Alert tone="error" withIcon title={tm(error)} /> : null}
    </ConfirmationDialog>
  </>;
}
