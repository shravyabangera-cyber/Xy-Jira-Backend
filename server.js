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

app.get('/api/config', (req, res) => {
  res.json({ jiraBaseUrl: JIRA_BASE_URL });
});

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

    // Use the Agile API to get boards for this project, then fetch active sprints
    // from those boards — avoids picking up cross-project sprints from shared tickets
    const boardsUrl = `${JIRA_BASE_URL}/rest/agile/1.0/board?projectKeyOrId=${projectKey}&maxResults=50`;
    const boardsRes = await axios.get(boardsUrl, { auth: jiraAuth });
    const boards = boardsRes.data.values || [];

    const sprintMap = {};
    for (const board of boards) {
      const sprintsUrl = `${JIRA_BASE_URL}/rest/agile/1.0/board/${board.id}/sprint?state=active&maxResults=50`;
      const sprintsRes = await axios.get(sprintsUrl, { auth: jiraAuth });
      for (const sprint of sprintsRes.data.values || []) {
        sprintMap[sprint.id] = sprint;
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
      range: 'Sprint History!A:N',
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

app.get('/api/sprint-collab-qa', async (req, res) => {
  try {
    const { sprints, projects } = req.query;
    if (!sprints) return res.json({ data: {} });

    const sprintList = sprints.split(',').map(s => s.trim()).filter(Boolean);
    const projectList = projects
      ? projects.split(',').map(p => p.trim()).filter(Boolean)
      : ['XYPOS', 'OMSXY', 'BEYON', 'FAB'];

    // Build a case-insensitive lookup so sheet sprint names match Jira sprint names
    const sprintNameMap = {};
    for (const sl of sprintList) {
      sprintNameMap[sl.toLowerCase().trim()] = sl;
    }

    const sprintJql = sprintList.map(s => `"${s}"`).join(',');
    const projectJql = projectList.join(',');
    const jql = encodeURIComponent(
      `project in (${projectJql}) AND sprint in (${sprintJql})`
    );
    const fields = `customfield_11335,customfield_11368,customfield_10020,customfield_10016,project,assignee,status`;

    // Bypass shared cache — fetch fresh so completedStoryPoints is always accurate
    let issues = [];
    let nextPageToken = null;
    do {
      const url = nextPageToken
        ? `${JIRA_BASE_URL}/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=${fields}&nextPageToken=${nextPageToken}`
        : `${JIRA_BASE_URL}/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=${fields}`;
      const response = await axios.get(url, { auth: jiraAuth });
      issues = issues.concat(response.data.issues || []);
      nextPageToken = response.data.nextPageToken || null;
      if (!nextPageToken) break;
    } while (nextPageToken);

    const DONE_STATUSES = new Set(['done', 'deployed', 'uat']);

    // data[sprintName][memberName] = { collaborations: N, qaAssignments: N, completedStoryPoints: N }
    const data = {};

    for (const issue of issues) {
      const issueSprints = issue.fields?.customfield_10020 || [];

      // Map each Jira sprint object to its canonical name, keeping the sprint state
      const matchedSprints = new Map(); // canonicalName -> sprint state
      for (const sprint of issueSprints) {
        const canonical = sprintNameMap[sprint.name.toLowerCase().trim()];
        if (canonical) matchedSprints.set(canonical, sprint.state);
      }

      for (const [sprintName, sprintState] of matchedSprints) {
        if (!data[sprintName]) data[sprintName] = {};

        const ensure = (name) => {
          if (!data[sprintName][name]) data[sprintName][name] = { collaborations: 0, qaAssignments: 0, completedStoryPoints: 0 };
        };

        // customfield_11335 = Collaborations (multi-user picker or single user)
        const collaborators = issue.fields?.customfield_11335;
        if (collaborators) {
          const collabList = Array.isArray(collaborators) ? collaborators : [collaborators];
          for (const collab of collabList) {
            const name = collab?.displayName || collab?.name;
            if (name) { ensure(name); data[sprintName][name].collaborations++; }
          }
        }

        // customfield_11368 = QA Assignee (multiple users picker — array)
        const qaAssignees = issue.fields?.customfield_11368;
        if (qaAssignees) {
          const qaList = Array.isArray(qaAssignees) ? qaAssignees : [qaAssignees];
          for (const qa of qaList) {
            const name = qa?.displayName || qa?.name;
            if (name) { ensure(name); data[sprintName][name].qaAssignments++; }
          }
        }

        // completedStoryPoints:
        // - For closed sprints: only count if the ticket is NOT also in an active sprint
        //   (prevents counting tickets that were incomplete in this sprint but done in a later sprint)
        // - For active sprints: count by current Done/Deployed/UAT status
        const statusName = (issue.fields?.status?.name || '').toLowerCase();
        const assigneeName = issue.fields?.assignee?.displayName || issue.fields?.assignee?.name;
        const points = parseFloat(issue.fields?.customfield_10016 || 0);
        const isInActiveSprintElsewhere = issueSprints.some(
          s => s.state === 'active' && !sprintNameMap[s.name.toLowerCase().trim()]
        );

        if (assigneeName && points > 0 && DONE_STATUSES.has(statusName)) {
          if (sprintState === 'closed' && isInActiveSprintElsewhere) {
            // Skip — ticket moved to an active sprint after this sprint closed; completion belongs to that sprint
          } else {
            ensure(assigneeName);
            data[sprintName][assigneeName].completedStoryPoints += points;
          }
        }
      }
    }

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

app.post('/api/export-to-sheets', async (req, res) => {
  try {
    const { sheetName, headers, rows } = req.body;
    if (!sheetName || !headers || !rows) {
      return res.status(400).json({ error: 'sheetName, headers, and rows are required' });
    }

    const auth = new google.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      },
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });
    const sheets = google.sheets({ version: 'v4', auth });
    const spreadsheetId = '1ydMg_vh3A5frohPHPe6Az16gv32TsRdnqM7xOwUViVg';

    // Check if sheet tab exists; create it if not, clear it if yes
    const spreadsheet = await sheets.spreadsheets.get({ spreadsheetId });
    const existingSheet = spreadsheet.data.sheets.find(s => s.properties.title === sheetName);

    if (!existingSheet) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests: [{ addSheet: { properties: { title: sheetName } } }] },
      });
    } else {
      await sheets.spreadsheets.values.clear({
        spreadsheetId,
        range: sheetName,
      });
    }

    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${sheetName}!A1`,
      valueInputOption: 'RAW',
      requestBody: { values: [headers, ...rows] },
    });

    res.json({ success: true, sheetName, rowCount: rows.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const fetchIssueChangelog = async (issueKey) => {
  const cacheKey = `changelog_${issueKey}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  let allItems = [];
  let startAt = 0;
  while (true) {
    const url = `${JIRA_BASE_URL}/rest/api/3/issue/${issueKey}/changelog?startAt=${startAt}&maxResults=100`;
    const response = await axios.get(url, { auth: jiraAuth });
    const values = response.data.values || [];
    allItems = allItems.concat(values);
    if (allItems.length >= response.data.total) break;
    startAt += values.length;
    if (values.length === 0) break;
  }

  setCache(cacheKey, allItems);
  return allItems;
};

app.get('/api/cycle-time/:projectKey', async (req, res) => {
  try {
    const { projectKey } = req.params;
    const startDate = req.query.startDate || '2026-01-01';
    const endDate = req.query.endDate || new Date().toISOString().split('T')[0];

    // Fetch tickets updated within the date range (catches anything worked on during that period)
    const jql = encodeURIComponent(
      `project=${projectKey} AND updated >= "${startDate}" AND updated <= "${endDate}" ORDER BY updated DESC`
    );
    const fields = `summary,status,assignee,customfield_11368`;
    const issues = await fetchAllJiraIssues(jql, fields);

    const rangeStart = new Date(startDate);
    const rangeEnd = new Date(endDate);
    rangeEnd.setHours(23, 59, 59, 999);

    // Fetch changelogs in batches of 10
    const BATCH_SIZE = 10;
    const changelogs = {};
    for (let i = 0; i < issues.length; i += BATCH_SIZE) {
      const batch = issues.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map(issue =>
          fetchIssueChangelog(issue.key).then(cl => ({ key: issue.key, changelog: cl }))
        )
      );
      for (const { key, changelog } of results) {
        changelogs[key] = changelog;
      }
    }

    const engineerStats = {};
    const qaStats = {};

    for (const issue of issues) {
      const changelog = changelogs[issue.key] || [];
      const assigneeName = issue.fields?.assignee?.displayName || 'Unassigned';
      const qaAssigneeField = issue.fields?.customfield_11368;
      const qaAssigneeName = Array.isArray(qaAssigneeField)
        ? qaAssigneeField[0]?.displayName || qaAssigneeField[0]?.name
        : qaAssigneeField?.displayName || qaAssigneeField?.name;

      changelog.sort((a, b) => new Date(a.created) - new Date(b.created));

      let inProgressAt = null;
      let doneAt = null;
      let qaAssignedAt = null;
      let uatOrDoneAt = null;

      for (const entry of changelog) {
        const created = new Date(entry.created);
        for (const item of entry.items || []) {
          if (item.field === 'status') {
            const to = (item.toString || '').toLowerCase();
            if (to === 'in progress' && !inProgressAt) {
              inProgressAt = created;
            }
            if ((to === 'done' || to === 'deployed') && !doneAt) {
              doneAt = created;
            }
            if ((to === 'uat' || to === 'done' || to === 'deployed') && !uatOrDoneAt) {
              uatOrDoneAt = created;
            }
          }
          if (item.field === 'customfield_11368' && item.toString && !qaAssignedAt) {
            qaAssignedAt = created;
          }
        }
      }

      // Engineer: only count tickets where the "done" transition falls within the date range
      if (inProgressAt && doneAt && inProgressAt < doneAt && doneAt >= rangeStart && doneAt <= rangeEnd) {
        const hours = (doneAt - inProgressAt) / (1000 * 60 * 60);
        if (!engineerStats[assigneeName]) {
          engineerStats[assigneeName] = { name: assigneeName, tickets: [] };
        }
        engineerStats[assigneeName].tickets.push({
          key: issue.key,
          summary: issue.fields?.summary,
          inProgressAt: inProgressAt.toISOString(),
          doneAt: doneAt.toISOString(),
          hours: Math.round(hours * 10) / 10,
          days: Math.round(hours / 24 * 10) / 10,
        });
      }

      // QA: only count tickets where uatOrDone falls within the date range
      if (qaAssigneeName && qaAssignedAt && uatOrDoneAt && qaAssignedAt < uatOrDoneAt && uatOrDoneAt >= rangeStart && uatOrDoneAt <= rangeEnd) {
        const hours = (uatOrDoneAt - qaAssignedAt) / (1000 * 60 * 60);
        if (!qaStats[qaAssigneeName]) {
          qaStats[qaAssigneeName] = { name: qaAssigneeName, tickets: [] };
        }
        qaStats[qaAssigneeName].tickets.push({
          key: issue.key,
          summary: issue.fields?.summary,
          qaAssignedAt: qaAssignedAt.toISOString(),
          uatOrDoneAt: uatOrDoneAt.toISOString(),
          hours: Math.round(hours * 10) / 10,
          days: Math.round(hours / 24 * 10) / 10,
        });
      }
    }

    const toSummary = (statsMap) =>
      Object.values(statsMap).map(entry => ({
        name: entry.name,
        ticketCount: entry.tickets.length,
        avgDays: entry.tickets.length > 0
          ? Math.round(entry.tickets.reduce((sum, t) => sum + t.days, 0) / entry.tickets.length * 10) / 10
          : 0,
        tickets: entry.tickets.sort((a, b) => b.days - a.days),
      })).sort((a, b) => a.avgDays - b.avgDays);

    res.json({
      engineers: toSummary(engineerStats),
      qa: toSummary(qaStats),
      totalIssues: issues.length,
      startDate,
      endDate,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});