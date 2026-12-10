import { createApp } from './src/app.js';
import { isSqlConfigured } from './src/db.js';

const PORT = Number(process.env.PORT) || 3000;
const app = createApp();

app.listen(PORT, '0.0.0.0', () => {
  const mode = isSqlConfigured() ? 'SQL Server' : 'local preview fallback store';
  console.log(`Pope Shenouda Seminary server listening on http://0.0.0.0:${PORT} (${mode})`);
});
