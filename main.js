const { app, BrowserWindow } = require('electron');
const { registerScheme, handleProtocol, createWindow } = require('./app-window');

registerScheme();

app.whenReady().then(() => {
  handleProtocol();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
