export function downloadFile(file:File) {
  const url=URL.createObjectURL(file),link=document.createElement('a');
  link.href=url;
  link.download=file.name;
  link.hidden=true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
  }
}
