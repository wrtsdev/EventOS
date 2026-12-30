// Connector catalog shown in Integrations and used by the server.
// Status is stated honestly:
//   live     EventOS talks to the service directly with your key
//   mcp      reach it through an MCP server you connect (yours, the vendor's or a
//            connector platform's)
//   planned  on the roadmap; until then use CSV or an MCP server
// Proprietary and confidential. © We Run These Streetz LLC.

export const CONNECTOR_GROUPS = [
  { id: 'payments', label: 'Payments' },
  { id: 'registration', label: 'Registration, ticketing and giving' },
  { id: 'crm', label: 'CRM and donor databases' },
  { id: 'mcp', label: 'Your own tools (MCP)' },
];

export const CONNECTORS = [
  { id: 'stripe', group: 'payments', label: 'Stripe payments', status: 'live', fields: ['secretKey', 'webhookSecret'], blurb: 'Collects registration fees and donations through Stripe Checkout. Money goes straight to your Stripe account.' },
  { id: 'runsignup', group: 'registration', label: 'RunSignup', status: 'live', movementOnly: true, fields: ['apiKey', 'apiSecret'], blurb: 'For runs, walks and races you already sell on RunSignup. Imports registrations into an event.' },
  { id: 'zeffy', group: 'registration', label: 'Zeffy', status: 'live', fields: ['bearerKey'], blurb: 'Free nonprofit ticketing and donation forms. Imports ticket buyers from a Zeffy campaign (read-only; Zeffy’s API is in beta).' },
  { id: 'givebutter', group: 'registration', label: 'Givebutter', status: 'live', fields: ['bearerKey'], blurb: 'Fundraising campaigns and event tickets. Imports ticket holders into an event.' },
  { id: 'hubspot', group: 'crm', label: 'HubSpot', status: 'live', fields: ['accessToken'], blurb: 'Sends participants who opted in to marketing email to your HubSpot contacts.' },
  { id: 'salesforce-npsp', group: 'crm', label: 'Salesforce Nonprofit Cloud', status: 'planned', blurb: 'Members, donors and campaigns.' },
  { id: 'bloomerang', group: 'crm', label: 'Bloomerang', status: 'planned', blurb: 'Constituents, households and gifts.' },
  { id: 'neon', group: 'crm', label: 'Neon CRM', status: 'planned', blurb: 'Members, memberships and events.' },
  { id: 'little-green-light', group: 'crm', label: 'Little Green Light', status: 'planned', blurb: 'Constituents and gifts.' },
  { id: 'eventbrite', group: 'registration', label: 'Eventbrite', status: 'planned', blurb: 'Attendees for ticketed gatherings.' },
];

export const FIELD_LABELS = {
  secretKey: ['Secret key', 'Starts with sk_live_ (or sk_test_ while testing). Stripe Dashboard → Developers → API keys.'],
  webhookSecret: ['Webhook signing secret', 'Starts with whsec_. Create the webhook below first, then paste its secret here.'],
  apiKey: ['API key', 'RunSignup → Partner/Affiliate → API keys.'],
  apiSecret: ['API secret', ''],
  accessToken: ['Private app access token', 'HubSpot → Settings → Integrations → Private apps. Scopes: crm.objects.contacts read/write, crm.schemas.contacts write.'],
  bearerKey: ['API key', 'Zeffy: Settings → Integrations → API → Create API key (organization admin). Givebutter: Settings → Integrations → API keys.'],
};

export const getConnector = (id) => CONNECTORS.find((c) => c.id === id) ?? null;
export const isMcpProvider = (id) => typeof id === 'string' && id.startsWith('mcp:');
