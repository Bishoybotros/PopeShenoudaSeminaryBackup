import { Request, Response, NextFunction } from 'express';
import { repo } from '../repo.js';

declare module 'express-session' {
  interface SessionData {
    userId?: number;
    role?: string;
    fullName?: string;
    profilePicture?: string | null;
    csrfSecret?: string;
    admissionFormToken?: string;
    admissionConfirmation?: {
      requestCode: string;
      fullName: string;
      submittedAt: string;
    };
    tempData?: {
      alertType?: string;
      alertMessage?: string;
      success?: string;
      importPreview?: string;
      studentImportPreview?: string;
      studentImportSummary?: string;
    };
  }
}

export async function attachLocals(req: Request, res: Response, next: NextFunction) {
  try {
    res.locals.currentPath = req.path;

    if (req.session.userId) {
      const freshUser = await repo.getUserById(req.session.userId);
      if (freshUser && freshUser.role) {
        req.session.fullName = freshUser.fullName;
        req.session.role = freshUser.role.name;
        req.session.profilePicture = freshUser.profilePicture ?? null;
        res.locals.sessionUser = {
          id: freshUser.id,
          role: freshUser.role.name,
          fullName: freshUser.fullName,
          email: freshUser.email,
          profilePicture: freshUser.profilePicture ?? null,
        };
      } else {
        res.locals.sessionUser = null;
      }
    } else {
      res.locals.sessionUser = null;
    }

    const isAdminPreview = req.query.preview === '1' && req.session.role === 'Admin';
    res.locals.isAdminPreview = isAdminPreview;
    res.locals.siteSettings = await repo.getCmsSettings(isAdminPreview ? 'Draft' : 'Published');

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
  } catch (err) {
    next(err);
  }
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
