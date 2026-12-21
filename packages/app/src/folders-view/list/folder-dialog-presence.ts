import { create } from "zustand";

/** How many folder sidebar dialog hosts are drawn now; Settings offers tidy only beside one. */
const useFolderDialogHosts = create<{ drawn: number }>(() => ({ drawn: 0 }));

/** Called by a dialog host as it is drawn; the returned function is called as it goes. */
export function registerFolderDialogHost(): () => void {
  useFolderDialogHosts.setState((state) => ({ drawn: state.drawn + 1 }));
  let gone = false;
  return () => {
    if (gone) return;
    gone = true;
    useFolderDialogHosts.setState((state) => ({ drawn: Math.max(0, state.drawn - 1) }));
  };
}

export function isFolderDialogHostDrawn(): boolean {
  return useFolderDialogHosts.getState().drawn > 0;
}

/** Whether a folder sidebar dialog host is drawn, so a request opened now is shown at once. */
export function useFolderDialogHostDrawn(): boolean {
  return useFolderDialogHosts((state) => state.drawn > 0);
}
