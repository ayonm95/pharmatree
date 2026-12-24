import React from "react";
import { BlankSheet } from "@/components/PackSheet";
import { repeatState } from "@/lib/sheet";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";

/** Batches while the ledger loads: blank sheets in the final layout. */
export function SheetSkeleton() {
  return (
    <div className="batch-grid" aria-busy="true" aria-label="Loading batches">
      {[60, 40].map((count) => (
        <Card key={count} className="stack">
          <Skeleton width="45%" height={26} />
          <Skeleton width="70%" height={16} />
          <BlankSheet states={repeatState("empty", count)} />
        </Card>
      ))}
    </div>
  );
}

function FormSkeleton({ fields }: { fields: number }) {
  return (
    <div className="fade-in" style={{ maxWidth: "720px" }} aria-busy="true" aria-label="Loading">
      <Card padding="lg" className="stack">
        {Array.from({ length: fields }, (_, i) => (
          <div key={i} className="field">
            <Skeleton width={120} height={16} />
            <Skeleton height={48} />
          </div>
        ))}
        <Skeleton width={150} height={44} />
      </Card>
    </div>
  );
}

export const CreateTabSkeleton = () => <FormSkeleton fields={3} />;
export const AdminTabSkeleton = () => <FormSkeleton fields={2} />;
export const TransfersSkeleton = () => <FormSkeleton fields={3} />;
