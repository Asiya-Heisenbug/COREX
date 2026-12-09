
const enterButton = document.getElementById("enterCampus");
const welcomeScreen = document.getElementById("welcomeScreen");
const dashboard = document.getElementById("campusDashboard");

if (enterButton && welcomeScreen && dashboard) {
    enterButton.addEventListener("click", () => {
        welcomeScreen.style.display = "none";
        dashboard.classList.add("active");

        window.scrollTo({
            top: 0,
            behavior: "smooth"
        });
    });
}

// Sidebar active navigation
document.querySelectorAll(".sidebar-nav .nav-link").forEach(link => {
    link.addEventListener("click", function () {
        document.querySelectorAll(".sidebar-nav .nav-link").forEach(item => {
            item.classList.remove("active");
        });

        this.classList.add("active");
    });
});
