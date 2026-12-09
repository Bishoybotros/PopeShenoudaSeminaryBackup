using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

namespace PopeShenoudaSeminary.Authorization
{
    /// <summary>
    /// Centralized, Session-based authorization attribute.
    /// Reads the user's Role from HttpContext.Session (set by AccountController on login).
    /// Allows access only to the roles listed in <see cref="AllowedRoles"/>.
    /// </summary>
    public class AuthorizeRolesAttribute : ActionFilterAttribute
    {
        public string[] AllowedRoles { get; }

        public AuthorizeRolesAttribute(params string[] allowedRoles)
        {
            AllowedRoles = allowedRoles;
        }

        public override void OnActionExecuting(ActionExecutingContext context)
        {
            var session = context.HttpContext.Session;
            var role = session.GetString("Role");
            var userId = session.GetInt32("UserId");

            // Not authenticated -> redirect to login
            if (userId == null || string.IsNullOrWhiteSpace(role))
            {
                context.Result = new RedirectToActionResult("Login", "Account", null);
                return;
            }

            // Role not in the allowed list -> forbidden
            if (!AllowedRoles.Contains(role))
            {
                context.Result = new RedirectToActionResult("AccessDenied", "Account", null);
                return;
            }

            base.OnActionExecuting(context);
        }
    }
}