const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { google } = require('googleapis');
require('dotenv').config();

const cache = {};
const CACHE_TTL = 5 * 60 * 1000;

const getCached = (key) => {
  const entry = cache[key];
  if (entry && Date.now() - entry.timestamp < CACHE_TTL) {
    return entry.data;
  }
  return null;
};

const setCache = (key, data) => {
  cache[key] = { data, timestamp: Date.now() };
};

const app = express();
app.use(cors());
app.use(express.json());

const JIRA_BASE_URL = process.env.JIRA_BASE_URL;
const JIRA_EMAIL = process.env.JIRA_EMAIL;
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN;

const jiraAuth = {
  username: JIRA_EMAIL,
  password: JIRA_API_TOKEN
};

const fetchAllJiraIssues = async (jql, fields) => {
  const cacheKey = `${jql}_${fields}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  let allIssues = [];
  let nextPageToken = null;
  do {
    const url = nextPageToken
      ? `${JIRA_BASE_URL}/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=${fields}&nextPageToken=${nextPageToken}`
      : `${JIRA_BASE_URL}/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=${fields}`;
    const response = await axios.get(url, { auth: jiraAuth });
    const issues = response.data.issues || [];
    allIssues = allIssues.concat(issues);
    nextPageToken = response.data.nextPageToken || null;
    if (!nextPageToken) break;
  } while (nextPageToken);

  setCache(cacheKey, allIssues);
  return allIssues;
};

app.get('/api/sprint-health/:projectKey', async (req, res) => {
  try {
    const { projectKey } = req.params;
    const jql = `project=${projectKey}+AND+sprint+in+openSprints()`;
    const fields = `summary,status,customfield_10020,customfield_10855`;
    const issues = await fetchAllJiraIssues(jql, fields);
    res.json({ issues, total: issues.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/resources/:projectKey', async (req, res) => {
  try {
    const { projectKey } = req.params;
    const jql = `project=${projectKey}+AND+sprint+in+openSprints()`;
    const fields = `summary,status,assignee,customfield_10020,customfield_11368,customfield_10016`;
    const issues = await fetchAllJiraIssues(jql, fields);
    res.json({ issues, total: issues.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/blockers/:projectKey', async (req, res) => {
  try {
    const { projectKey } = req.params;
    const jql = `project=${projectKey}+AND+sprint+in+openSprints()+AND+%22work+hold+reason%5Bdropdown%5D%22+in+(BLOCKED,%22DEFINITION+INCOMPLETE%22)`;
    const fields = `summary,status,assignee,customfield_10855,customfield_10020`;
    const issues = await fetchAllJiraIssues(jql, fields);
    res.json({ issues, total: issues.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/sprints', async (req, res) => {
  try {
    const projects = ['XYPOS', 'OMSXY', 'BEYON', 'FAB'];
    const results = {};
    for (const project of projects) {
      const jql = `project=${project}+AND+sprint+in+openSprints()`;
      const fields = `summary,status,customfield_10020`;
      const issues = await fetchAllJiraIssues(jql, fields);
      results[project] = { issues, total: issues.length };
    }
    res.json(results);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/trigger/sprint-health', async (req, res) => {
  try {
    await axios.post(process.env.WEBHOOK_SPRINT_HEALTH, {});
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/trigger/burndown', async (req, res) => {
  try {
    await axios.post(process.env.WEBHOOK_BURNDOWN, {});
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/trigger/resource-utilization', async (req, res) => {
  try {
    await axios.post(process.env.WEBHOOK_RESOURCE_UTILIZATION, {});
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/trigger/sprint-snapshot', async (req, res) => {
  try {
    await axios.get(process.env.WEBHOOK_SPRINT_SNAPSHOT, {});
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/release-notes/:projectKey', async (req, res) => {
  try {
    const { projectKey } = req.params;
    const jql = `project=${projectKey}+AND+status+%3D+%22Deployed%22+AND+sprint+in+openSprints()`;
    const fields = `summary,status,assignee,fixVersions,priority,issuetype,customfield_10020`;
    const issues = await fetchAllJiraIssues(jql, fields);
    const sprintGroups = {};
    for (const issue of issues) {
      const sprints = issue.fields?.customfield_10020 || [];
      for (const sprint of sprints) {
        if (sprint.state === 'active') {
          const sprintName = sprint.name;
          if (!sprintGroups[sprintName]) {
            sprintGroups[sprintName] = [];
          }
          sprintGroups[sprintName].push(issue);
        }
      }
    }
    res.json({ sprintGroups, total: issues.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/active-sprints/:projectKey', async (req, res) => {
  try {
    const { projectKey } = req.params;
    const jql = `project=${projectKey}+AND+sprint+in+openSprints()`;
    const fields = `customfield_10020`;
    const issues = await fetchAllJiraIssues(jql, fields);
    const sprintMap = {};
    for (const issue of issues) {
      const sprints = issue.fields?.customfield_10020 || [];
      for (const sprint of sprints) {
        if (sprint.state === 'active') {
          sprintMap[sprint.id] = sprint;
        }
      }
    }
    res.json({ sprints: Object.values(sprintMap) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/search', async (req, res) => {
  try {
    const { query } = req.query;
    if (!query) return res.json({ issues: [] });
    const jql = `project+in+(XYPOS,OMSXY,BEYON,FAB)+AND+sprint+in+openSprints()+AND+(summary+~+%22${encodeURIComponent(query)}%22+OR+assignee+%3D+%22${encodeURIComponent(query)}%22+OR+issue+%3D+%22${encodeURIComponent(query)}%22)+ORDER+BY+created+DESC`;
    const fields = `summary,status,assignee,project,customfield_10020,customfield_10855`;
    const issues = await fetchAllJiraIssues(jql, fields);
    res.json({ issues, total: issues.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/member/:name', async (req, res) => {
  try {
    const { name } = req.params;
    const jql = `project+in+(XYPOS,OMSXY,BEYON,FAB)+AND+sprint+in+openSprints()+AND+assignee+%3D+%22${encodeURIComponent(name)}%22`;
    const fields = `summary,status,assignee,project,customfield_10020,customfield_10855,issuetype,priority`;
    const issues = await fetchAllJiraIssues(jql, fields);
    res.json({ issues, total: issues.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/sprint-history', async (req, res) => {
  try {
    const auth = new google.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      },
      scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
    });
    const sheets = google.sheets({ version: 'v4', auth });
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: '1ydMg_vh3A5frohPHPe6Az16gv32TsRdnqM7xOwUViVg',
      range: 'Sprint History!A:L',
    });
    const rows = response.data.values || [];
    const headers = rows[0];
    const data = rows.slice(1).map(row => {
      const obj = {};
      headers.forEach((h, i) => obj[h] = row[i] || '');
      return obj;
    });
    res.json({ data });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/velocity-data', async (req, res) => {
  try {
    const auth = new google.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      },
      scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
    });
    const sheets = google.sheets({ version: 'v4', auth });
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: '1ydMg_vh3A5frohPHPe6Az16gv32TsRdnqM7xOwUViVg',
      range: 'VelocityData!A:M',
    });
    const rows = response.data.values || [];
    const headers = rows[0];
    const data = rows.slice(1).map(row => {
      const obj = {};
      headers.forEach((h, i) => obj[h] = row[i] || '0');
      return obj;
    });
    res.json({ data });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
app.post('/api/trigger/velocity-data', async (req, res) => {
  try {
    await axios.get(process.env.WEBHOOK_VELOCITY_DATA, {});
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});