// Curated MCP servers that are useful for a personal Telegram assistant.
// Adding a template only creates the URL row; secrets stay in the normal MCP
// headers flow and are never stored in this file.
export const MCP_TEMPLATES = [
  {
    id: 'google-drive',
    name: 'Google Drive',
    badge: 'OAuth',
    url: 'https://drivemcp.googleapis.com/mcp/v1self',
    description:
      'Поиск и чтение файлов Google Drive. Нужен OAuth access token с доступом к Drive.',
    headerHint: 'Authorization: Bearer <Google OAuth access token>',
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    badge: 'OAuth',
    url: 'https://calendarmcp.googleapis.com/mcp/v1self',
    description:
      'События и свободные слоты Google Calendar. Нужен OAuth access token с доступом к Calendar.',
    headerHint: 'Authorization: Bearer <Google OAuth access token>',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    badge: 'OAuth',
    url: 'https://gmailmcp.googleapis.com/mcp/v1self',
    description:
      'Поиск и чтение писем Gmail, черновики. Нужен OAuth access token с доступом к Gmail.',
    headerHint: 'Authorization: Bearer <Google OAuth access token>',
  },
  {
    id: 'google-tasks',
    name: 'Google Tasks',
    badge: 'OAuth',
    url: 'https://tasksmcp.googleapis.com/mcp/v1self',
    description:
      'Список задач Google Tasks. Нужен OAuth access token с доступом к Tasks.',
    headerHint: 'Authorization: Bearer <Google OAuth access token>',
  },
  {
    id: 'exa',
    name: 'Exa Search',
    badge: 'поиск',
    url: 'https://mcp.exa.ai/mcp',
    description:
      'Альтернативный MCP-поиск. Встроенный Exa уже используется в веб-поиске, отдельный сервер нужен только для своих сценариев.',
    headerHint: 'Обычно ключ не нужен.',
  },
  {
    id: 'notion',
    name: 'Notion',
    badge: 'MCP',
    url: 'https://mcp.notion.com/mcp',
    description:
      'Поиск и чтение страниц Notion. Может потребоваться OAuth или токен интеграции.',
    headerHint: 'Authorization: Bearer <Notion token>',
  },
  {
    id: 'github',
    name: 'GitHub',
    badge: 'MCP',
    url: 'https://api.githubcopilot.com/mcp/',
    description:
      'Репозитории, issues и pull requests GitHub. Нужен GitHub token или OAuth.',
    headerHint: 'Authorization: Bearer <GitHub token>',
  },
];

export function getMcpTemplate(id) {
  return MCP_TEMPLATES.find((item) => item.id === id) || null;
}
