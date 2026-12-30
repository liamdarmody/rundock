'use strict';
// A port nobody answers on, held for as long as a test needs it.
//
// A test that needs to see what happens when Rundock can't be reached needs a
// port no server is on. Taking a free one and closing it is not enough: from
// then on it is anybody's, and a test file running at the same time can be
// given it and answer. So the port stays taken, and every connection to it is
// closed without a byte of an answer.
//
// THE HOLD RUNS IN A THREAD OF ITS OWN. Some tests run the hook with
// spawnSync, which stops their own thread until the hook ends. A server there
// could never close the hook's connection, and the hook waits five minutes.
//
// Every hold must be released, in an `after` hook or a `finally`: one that is
// not keeps its file open, and the stall guard ends that file as a failure.
const net = require('node:net');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const HOLDER = 'rundock-test-held-port';
// The port asked for, 0 being any free one. Moved only by the test of a port
// that can't be held.
const seam = { port: 0 };

// Resolves to { port, release }, where release() resolves once the port is
// free. Rejects, giving no port, if one can't be held.
async function holdPort() {
  // No execArgv, so the holder does not load the files the test run requires.
  const worker = new Worker(__filename, { workerData: { holder: HOLDER, port: seam.port }, execArgv: [] });
  let problem = null;
  worker.on('error', (e) => { problem = e; });
  const ended = new Promise((resolve) => worker.once('exit', resolve));
  const told = await Promise.race([new Promise((resolve) => worker.once('message', resolve)), ended]);
  if (!told || !told.port) {
    await ended;
    throw problem || Object.assign(new Error(`no port could be held: ${told && told.code}`), { code: told && told.code });
  }
  let released = null;
  async function release() {
    // The holder closes its server and ends by itself. Stopping it part-way
    // would cut off the coverage file it writes as it ends.
    worker.postMessage('release');
    await ended;
    if (problem) throw problem;
  }
  return { port: told.port, release: () => (released ||= release()) };
}

function hold(port) {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.destroy();
  });
  server.once('error', (e) => parentPort.postMessage({ code: e.code }));
  server.listen(port, '127.0.0.1', () => {
    parentPort.once('message', () => server.close());
    parentPort.postMessage({ port: server.address().port });
  });
}

if (!isMainThread && workerData && workerData.holder === HOLDER) hold(workerData.port);

module.exports = { holdPort, seam };
