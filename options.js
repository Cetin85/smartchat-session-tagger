document.addEventListener('DOMContentLoaded', () => {
  // Elements
  const urlInput = document.getElementById('jira-url');
  const emailInput = document.getElementById('jira-email');
  const tokenInput = document.getElementById('jira-token');
  const projectInput = document.getElementById('jira-project');
  const issueTypeInput = document.getElementById('jira-issue-type');
  const statusMsg = document.getElementById('status-message');
  const form = document.getElementById('options-form');

  // Load saved options or set default values
  chrome.storage.local.get(['jiraConfig'], (result) => {
    if (result.jiraConfig) {
      urlInput.value = result.jiraConfig.url || '';
      emailInput.value = result.jiraConfig.email || '';
      tokenInput.value = result.jiraConfig.token || '';
      projectInput.value = result.jiraConfig.project || '';
      issueTypeInput.value = result.jiraConfig.issueType || '';
    } else {
      // Pre-fill defaults
      urlInput.value = 'https://whizdomai.atlassian.net';
      emailInput.value = 'cetin@giti2c.com';
      tokenInput.value = ''; // API Token must be entered manually for security reasons
      projectInput.value = 'SC';
      issueTypeInput.value = 'Task';
    }
  });

  // Save options
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    
    const config = {
      url: urlInput.value.trim().replace(/\/$/, ''), // Remove trailing slash
      email: emailInput.value.trim(),
      token: tokenInput.value.trim(),
      project: projectInput.value.trim(),
      issueType: issueTypeInput.value.trim()
    };

    chrome.storage.local.set({ jiraConfig: config }, () => {
      statusMsg.textContent = 'Settings saved successfully!';
      statusMsg.className = 'status-msg status-success';
      
      setTimeout(() => {
        statusMsg.textContent = '';
      }, 3000);
    });
  });
});
