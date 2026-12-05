# Contributing to AtlasNode

Thank you for your interest in contributing to AtlasNode! This document provides guidelines and instructions for contributing.

## Code of Conduct

- Be respectful and inclusive
- Welcome newcomers and help them get started
- Focus on constructive criticism
- Assume good intentions

## How to Contribute

### Reporting Bugs

1. Check if the bug has already been reported in Issues
2. If not, create a new issue with:
   - Clear title and description
   - Steps to reproduce
   - Expected vs actual behavior
   - Environment details (OS, Docker version, etc.)
   - Logs if applicable

### Suggesting Features

1. Check existing issues for similar suggestions
2. Create a new issue with:
   - Clear description of the feature
   - Use case and benefits
   - Possible implementation approach

### Pull Requests

1. Fork the repository
2. Create a feature branch from `main`
3. Make your changes
4. Test your changes thoroughly
5. Update documentation if needed
6. Submit a pull request

#### PR Guidelines

- Keep changes focused and atomic
- Write clear commit messages
- Include tests if applicable
- Update README.md if adding features
- Follow existing code style
- Ensure Docker builds work

## Development Setup

See the Development section in README.md for setup instructions.

## Code Style

- **JavaScript/Node.js**: Use modern ES6+ syntax
- **React**: Functional components with hooks
- **Naming**: camelCase for variables, PascalCase for components
- **Comments**: Explain why, not what
- **Error Handling**: Always handle errors gracefully

## Testing

- Test new features locally
- Verify Docker builds work
- Test on multiple browsers (frontend)
- Check agent installation on different OS

### Backend unit tests

The backend has a Jest suite covering the modules whose logic can be exercised
without a database or network: `src/utils/crypto.js` (credential encryption),
`src/utils/audit.js` (audit query building) and `src/middleware/auth.js`
(token and role checks).

```bash
cd backend
npm ci
npm test              # run the suite once
npm run test:watch    # re-run on change
npm run test:coverage # run with a coverage report in backend/coverage
```

The tests mock `src/database`, so no Postgres instance, `.env` file or SSH
target is needed. Keep new tests in that spirit: a unit test must not require a
running service. The **Tests** workflow runs this suite on every push to `main`
and `DEV`, and on every pull request into `main`, so a red suite blocks the PR.

## Questions?

Feel free to open an issue for any questions about contributing!

