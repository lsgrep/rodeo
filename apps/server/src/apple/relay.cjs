// Only the signed-in VM runs this MCP client transport. No shell or project
// code runs here. The other end is the project VM's stdio, never a host shell.
const socket = require('node:net').connect('/run/workspace');
socket.on('error', () => process.exit(1));
socket.on('close', () => process.exit(0));
process.stdin.pipe(socket).pipe(process.stdout);
