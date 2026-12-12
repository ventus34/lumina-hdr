export function createNotifications({ toast, loadingOverlay, loadingText }) {
  const operations = new Map();
  let toastTimeout;
  function refreshLoading() {
    const label = [...operations.values()].at(-1);
    loadingOverlay.classList.toggle('active', Boolean(label));
    if (label) loadingText.textContent = label;
  }
  return {
    show(message, type = 'success') {
      clearTimeout(toastTimeout);
      toast.textContent = message;
      toast.className = `toast show ${type}`;
      toastTimeout = setTimeout(() => toast.classList.remove('show'), 3000);
    },
    begin(label) {
      const token = Symbol('loading');
      operations.set(token, label);
      refreshLoading();
      return () => {
        operations.delete(token);
        refreshLoading();
      };
    }
  };
}
