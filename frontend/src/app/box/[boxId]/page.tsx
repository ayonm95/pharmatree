import { BoxPublicStatusView } from "@/components/v3/BoxPublicStatusView";

export default async function PublicBoxStatusPage({
  params,
}: {
  params: Promise<{ boxId: string }>;
}) {
  const { boxId } = await params;
  return <BoxPublicStatusView boxId={decodeURIComponent(boxId)} />;
}
