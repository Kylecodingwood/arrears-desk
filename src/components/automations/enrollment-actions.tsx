import { OwnerActionForm } from "@/components/owners/action-form";
import { Button } from "@/components/ui/button";
import type { OwnerActionState } from "@/app/owners/[ownerId]/actions";

type Act = (prev: OwnerActionState, formData: FormData) => Promise<OwnerActionState>;

/** Retry / skip / end buttons for one enrollment; which ones show depends on its status. */
export function EnrollmentActions({
  status, retry, skip, cancel,
}: { status: string; retry: Act; skip: Act; cancel: Act }) {
  const open = status === "running" || status === "held" || status === "failed";
  if (!open) return null;
  return (
    <div className="flex flex-wrap items-start gap-2">
      {status === "failed" && (
        <>
          <OwnerActionForm action={retry}><Button type="submit" size="sm" variant="outline">Retry</Button></OwnerActionForm>
          <OwnerActionForm action={skip}><Button type="submit" size="sm" variant="outline">Skip this step</Button></OwnerActionForm>
        </>
      )}
      <OwnerActionForm action={cancel} confirm="Take this owner out of the automation?">
        <Button type="submit" size="sm" variant="outline">End</Button>
      </OwnerActionForm>
    </div>
  );
}
