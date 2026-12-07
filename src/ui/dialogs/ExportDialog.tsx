import { setDialog } from '../../state/store';
import { Dialog } from '../components/controls';

export function ExportDialog() {
  return (
    <Dialog title="Referenzbilder exportieren" onClose={() => setDialog(null)}>
      Wird geladen …
    </Dialog>
  );
}
