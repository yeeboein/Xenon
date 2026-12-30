'use strict';
const { StringDecoder } = require('string_decoder');

/** Call fn once per newline-terminated line of a stream. */
function lineReader(stream, fn) {
  const decoder = new StringDecoder('utf8');
  let buf = '';
  stream.on('data', (chunk) => {
    buf += decoder.write(chunk);
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) fn(line);
    }
  });
}

module.exports = { lineReader };
