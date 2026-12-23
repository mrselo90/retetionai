/** A stored segment key ("at_risk") as merchants read it ("At risk"). */
export function segmentLabel(segment?: string | null): string {
  const words = (segment || 'new').replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
