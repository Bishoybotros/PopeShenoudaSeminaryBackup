using Microsoft.AspNetCore.Mvc;

public class HomeController : Controller
{
    public IActionResult Index()
    {
        ViewData["Title"] = "الرئيسية";
        ViewData["Description"] =
            "كلية البابا شنودة الثالث الإكليريكية بشبرا الخيمة - Pope Shenouda Seminary";

        return View();
    }

    public IActionResult About()
    {
        return View();
    }
    public IActionResult Teachers()
    {
        return View();
    }
    public IActionResult Student()
    {
        return View();
    }
}
