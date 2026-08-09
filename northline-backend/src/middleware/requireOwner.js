// Must run after requireAuth, since it relies on req.account being set.
function requireOwner(req, res, next) {
  if (!req.account || req.account.role !== 'owner') {
    return res.status(403).json({ error: 'Owner access only.' });
  }
  next();
}

module.exports = requireOwner;
