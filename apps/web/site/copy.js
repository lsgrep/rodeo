const copy = document.getElementById('copy');
const label = copy.querySelector('[role="status"]');
const commands = document.getElementById('commands');
if (navigator.clipboard?.writeText) {
  copy.hidden = false;
  let reset;
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(commands.textContent);
      label.textContent = 'Copied';
    } catch {
      window.getSelection()?.selectAllChildren(commands);
      label.textContent = 'Copy manually';
    }
    clearTimeout(reset);
    reset = setTimeout(() => { label.textContent = 'Copy'; }, 2400);
  });
}
