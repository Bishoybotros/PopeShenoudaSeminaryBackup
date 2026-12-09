import { Request, Response, NextFunction } from 'express';

declare module 'express-session' {
  interface SessionData {
    userId?: number;
    role?: string;
    fullName?: string;
    tempData?: {
      alertType?: string;
      alertMessage?: string;
      success?: string;
      importPreview?: string;
    };
  }
}

export function attachLocals(req: Request, res: Response, next: NextFunction) {
  res.locals.currentPath = req.path;
  res.locals.sessionUser = req.session.userId
    ? {
        id: req.session.userId,
        role: req.session.role,
        fullName: req.session.fullName,
      }
    : null;

  // Pop TempData-like flash messages from session once per render
  const temp = req.session.tempData ?? {};
  res.locals.tempData = {
    alertType: temp.alertType ?? null,
    alertMessage: temp.alertMessage ?? null,
    success: temp.success ?? null,
  };
  if (req.session.tempData) {
    delete req.session.tempData.alertType;
    delete req.session.tempData.alertMessage;
    delete req.session.tempData.success;
  }

  next();
}

export function setFlash(
  req: Request,
  data: { alertType?: string; alertMessage?: string; success?: string }
) {
  req.session.tempData = {
    ...(req.session.tempData ?? {}),
    ...data,
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId || !req.session.role) {
    return res.redirect('/Account/Login');
  }
  next();
}

export function authorizeRoles(...allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.session.userId || !req.session.role) {
      return res.redirect('/Account/Login');
    }
    if (!allowedRoles.includes(req.session.role)) {
      return res.redirect('/Account/AccessDenied');
    }
    next();
  };
}
