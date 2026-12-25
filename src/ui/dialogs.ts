import { EditDialog } from "./EditDialog";
import { CircuitTextDialog } from "./CircuitTextDialog";
import { SeriesRLDialog } from "./SeriesRLDialog";
import { ModalDialog } from "./ModalDialog";

/** While a dialog is open the canvas and the keyboard shortcuts are inactive. */
export function isDialogOpen(): boolean {
  return EditDialog.isOpen || CircuitTextDialog.isOpen || SeriesRLDialog.isOpen || ModalDialog.isOpen;
}
