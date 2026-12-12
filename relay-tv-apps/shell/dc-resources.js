// Tells the Claude Design runtime (support.js) to load React/Babel from the
// vendored copies instead of unpkg, so the apps work fully offline.
window.__resources = {
  'https://unpkg.com/react@18.3.1/umd/react.production.min.js': './vendor/react.production.min.js',
  'https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js': './vendor/react-dom.production.min.js',
  'https://unpkg.com/@babel/standalone@7.29.0/babel.min.js': './vendor/babel.min.js',
};
