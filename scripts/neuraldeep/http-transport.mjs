// Only retry socket establishment. Undici cannot write HTTP headers or a model
// request body until the connector hands it an authenticated socket.
export function neuralDeepConnector(buildConnector) {
  // Leave room inside the 12-second metadata deadline for a new connection.
  // The final dial uses the library's normal timeout; request deadlines still apply.
  const quick = buildConnector({timeout: 2500});
  const normal = buildConnector({});
  return function connect(options, callback) {
    function dial(attempt) {
      const last = attempt === 3;
      const open = last ? normal : quick;
      open(options, (error, socket) => {
        if (!last && error?.code === 'UND_ERR_CONNECT_TIMEOUT') {
          dial(attempt + 1);
        } else {
          callback(error, socket);
        }
      });
    }
    dial(1);
  };
}

export function createNeuralDeepDispatcher(options) {
  const require = process.getBuiltinModule('node:module').createRequire(new URL('../../interfaces/control-center/package.json', import.meta.url));
  const {Agent, buildConnector} = require('undici');
  return new Agent({...options, connect: neuralDeepConnector(buildConnector)});
}

// Each official origin gets one keep-alive connection for its short reads.
// The pool holds sockets only. Credentials and freshness belong to each request.
let metadataDispatcher;
export function fetchNeuralDeepMetadata(url, init) {
  metadataDispatcher ??= createNeuralDeepDispatcher({connections: 1});
  return globalThis.fetch(url, {...init, dispatcher: metadataDispatcher});
}
