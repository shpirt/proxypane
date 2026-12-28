export function skipSheetSpringBack(): void {
  // ArkUI springs back before onWillDismiss if this hook is absent.
  // Sheets that always accept dismissal leave the gesture at its release position.
}
