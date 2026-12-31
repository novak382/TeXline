// Test entry only. The observer survives the destruction of this WebView.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const mark = (name, value) => api.invoke('debug.writeText', {
  path: dir + '/' + name + '.json', text: JSON.stringify(value)
});
function requireState(value, reason) {
  if (!value) throw Error(reason);
}
const ed = app.editor;
let cycle = 0;
try {
  while ((await api.invoke('file.stat', {path: dir + '/closed-' + cycle + '.json'})).exists) {
    if (++cycle > 3) throw Error('Unexpected extra restart');
  }
  app.settings.autoCompileMode = 'manual';
  if (cycle) {
    requireState(!app.currentFilePath && !ed.getText() && !ed.isDirty(), 'Expected a clean restart');
    requireState(await app.openFileByPath(dir + '\\中文 test.tex'), 'Reopen failed');
  }
  const source = ed.getText();
  requireState(source.startsWith('% park fixture\n') && source.includes('保留原文'), 'Unexpected content');
  requireState(!ed.isDirty() && !ed.view.composing, 'Unexpected editor state');
  ed.view.dispatch({changes: {from: 0, insert: '写作\n'}, userEvent: 'input.type'});
  requireState(ed.getText() === '写作\n' + source && ed.isDirty(), 'Edit failed');
  ed.undo();
  requireState(ed.getText() === source && !ed.isDirty(), 'Undo failed');
  if (cycle === 3) {
    await pause(200);
    await api.invoke('debug.capturePng', {path: dir + '/reopened.png', target: 'editor'});
    await mark('finished', {cycle, restored: true});
    return await api.invoke('window.close');
  }
  // Some layouts replace the pristine untitled tab, others keep it.
  const extra = app.openBuffers.filter(tab => tab.id !== app.activeBufferId);
  for (const tab of extra) {
    requireState(!tab.filePath && !app.isBufferDirty(tab), 'Unexpected background tab');
    requireState(await app.closeBuffer(tab.id), 'Cannot close blank tab');
  }
  requireState(await app.closeBuffer(), 'Cannot close document');
  requireState(!app.currentFilePath && !ed.isDirty() && !ed.getText(), 'Dirty empty workspace');
  await mark('closed-' + cycle, {cycle});
} catch (error) {
  await mark('failure', {cycle, error: String(error)});
  await api.invoke('window.close');
}
