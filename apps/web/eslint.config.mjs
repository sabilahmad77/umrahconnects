import { defineConfig } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

export default defineConfig([
  { ignores: ['.next*/**', 'node_modules/**', 'next-env.d.ts'] },
  ...nextVitals,
  {
    // New in eslint-plugin-react-hooks 7. They flag patterns this code uses on
    // purpose (latest-value refs, state restored in a mount effect), which still
    // work without the React Compiler. Reported as warnings until each place is
    // migrated; then remove this override. Enable the compiler only after that.
    rules: {
      'react-hooks/immutability': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
    },
  },
]);
