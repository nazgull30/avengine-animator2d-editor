// Unprivileged armv7 Vulkan probe. Runs from an adb shell process, loads the
// platform loader, creates one instance and reports what it can enumerate.
// It never changes a device setting and touches only its own process.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <vulkan/vulkan.h>

static void report_context(void) {
    char line[256];
    FILE *f = fopen("/proc/self/attr/current", "r");
    if (f) {
        if (fgets(line, sizeof line, f)) {
            line[strcspn(line, "\n")] = '\0';
            printf("selinux: %s\n", line);
        }
        fclose(f);
    }
    printf("uid: %u euid: %u\n", (unsigned)getuid(), (unsigned)geteuid());
    printf("accessible /vendor/lib/hw/vulkan.universal7884B.so: %s\n",
           access("/vendor/lib/hw/vulkan.universal7884B.so", R_OK) == 0 ? "yes" : "no");
}

typedef struct hw_module_t {
    uint32_t tag;
    uint16_t module_api_version;
    uint16_t hal_api_version;
    const char *id;
    const char *name;
    const char *author;
    void *methods;
    void *dso;
    uint32_t reserved[32 - 7];
} hw_module_t;

static void probe_hw_get_module(void) {
    void *hardware = dlopen("libhardware.so", RTLD_NOW | RTLD_LOCAL);
    if (!hardware) {
        printf("dlopen libhardware.so: failed: %s\n", dlerror());
        return;
    }
    int (*get_module)(const char *, const hw_module_t **) =
        (int (*)(const char *, const hw_module_t **))dlsym(hardware, "hw_get_module");
    if (!get_module) {
        printf("dlsym hw_get_module: failed: %s\n", dlerror());
        dlclose(hardware);
        return;
    }
    const hw_module_t *module = NULL;
    int status = get_module("vulkan", &module);
    if (status == 0 && module) {
        printf("hw_get_module(\"vulkan\"): 0, id=%s name=%s\n", module->id, module->name);
    } else {
        printf("hw_get_module(\"vulkan\"): %d (ENOENT=%d)\n", status, -2);
    }
    dlclose(hardware);
}

static void probe_vendor_library(void) {
    const char *paths[] = {
        "/vendor/lib/hw/vulkan.universal7884B.so",
        "/vendor/lib/egl/libGLES_mali.so",
        "vulkan.universal7884B.so",
    };
    for (size_t i = 0; i < sizeof paths / sizeof paths[0]; ++i) {
        dlerror();
        void *handle = dlopen(paths[i], RTLD_NOW | RTLD_LOCAL);
        if (!handle) {
            printf("dlopen %s: failed: %s\n", paths[i], dlerror());
            continue;
        }
        void *icd = dlsym(handle, "vk_icdGetInstanceProcAddr");
        void *neg = dlsym(handle, "vk_icdNegotiateLoaderICDInterfaceVersion");
        printf("dlopen %s: ok, vk_icdGetInstanceProcAddr=%s, vk_icdNegotiateLoaderICDInterfaceVersion=%s\n",
               paths[i], icd ? "present" : "absent", neg ? "present" : "absent");
        dlclose(handle);
    }
}

static void probe_vendor_direct(void) {
    const char *path = "/vendor/lib/hw/vulkan.universal7884B.so";
    void *handle = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (!handle) {
        printf("direct %s: dlopen failed: %s\n", path, dlerror());
        return;
    }
    PFN_vkGetInstanceProcAddr gipa =
        (PFN_vkGetInstanceProcAddr)dlsym(handle, "vkGetInstanceProcAddr");
    if (!gipa) {
        printf("direct %s: vkGetInstanceProcAddr absent\n", path);
        dlclose(handle);
        return;
    }
    uint32_t version = 0;
    PFN_vkEnumerateInstanceVersion enumerate_version =
        (PFN_vkEnumerateInstanceVersion)gipa(NULL, "vkEnumerateInstanceVersion");
    if (enumerate_version) enumerate_version(&version);
    printf("direct vendor instance-version: %u.%u.%u\n", VK_VERSION_MAJOR(version),
           VK_VERSION_MINOR(version), VK_VERSION_PATCH(version));
    VkApplicationInfo app = {
        .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO,
        .pApplicationName = "vulkan-probe-direct",
        .apiVersion = version ? version : VK_API_VERSION_1_0,
    };
    VkInstanceCreateInfo create = {
        .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO,
        .pApplicationInfo = &app,
    };
    PFN_vkCreateInstance create_instance = (PFN_vkCreateInstance)gipa(NULL, "vkCreateInstance");
    VkInstance instance = VK_NULL_HANDLE;
    VkResult result = create_instance(&create, NULL, &instance);
    printf("direct vendor vkCreateInstance: %d\n", result);
    if (result != VK_SUCCESS) {
        dlclose(handle);
        return;
    }
    PFN_vkEnumeratePhysicalDevices enumerate =
        (PFN_vkEnumeratePhysicalDevices)gipa(instance, "vkEnumeratePhysicalDevices");
    uint32_t count = 0;
    result = enumerate(instance, &count, NULL);
    printf("direct vendor vkEnumeratePhysicalDevices: result %d, devices %u\n", result, count);
    if (result == VK_SUCCESS && count > 0 && count <= 8) {
        VkPhysicalDevice devices[8];
        if (enumerate(instance, &count, devices) == VK_SUCCESS) {
            PFN_vkGetPhysicalDeviceProperties get_properties =
                (PFN_vkGetPhysicalDeviceProperties)gipa(instance, "vkGetPhysicalDeviceProperties");
            for (uint32_t i = 0; i < count; ++i) {
                VkPhysicalDeviceProperties properties;
                get_properties(devices[i], &properties);
                printf("direct vendor device %u: %s, api %u.%u.%u\n", i, properties.deviceName,
                       VK_VERSION_MAJOR(properties.apiVersion),
                       VK_VERSION_MINOR(properties.apiVersion),
                       VK_VERSION_PATCH(properties.apiVersion));
            }
        }
    }
    PFN_vkDestroyInstance destroy_instance = (PFN_vkDestroyInstance)gipa(instance, "vkDestroyInstance");
    destroy_instance(instance, NULL);
    dlclose(handle);
}

int main(void) {
    setvbuf(stdout, NULL, _IOLBF, 0);
    printf("probe: armv7 shell process\n");
    report_context();

    dlerror();
    void *loader = dlopen("libvulkan.so", RTLD_NOW | RTLD_LOCAL);
    if (!loader) {
        printf("dlopen libvulkan.so: failed: %s\n", dlerror());
        return 1;
    }
    printf("dlopen libvulkan.so: ok\n");

    PFN_vkGetInstanceProcAddr gipa =
        (PFN_vkGetInstanceProcAddr)dlsym(loader, "vkGetInstanceProcAddr");
    if (!gipa) {
        printf("dlsym vkGetInstanceProcAddr: failed: %s\n", dlerror());
        return 1;
    }
    PFN_vkEnumerateInstanceVersion enumerate_version =
        (PFN_vkEnumerateInstanceVersion)gipa(NULL, "vkEnumerateInstanceVersion");
    uint32_t instance_version = 0;
    if (enumerate_version && enumerate_version(&instance_version) == VK_SUCCESS) {
        printf("instance-version: %u.%u.%u (raw %u)\n",
               VK_VERSION_MAJOR(instance_version), VK_VERSION_MINOR(instance_version),
               VK_VERSION_PATCH(instance_version), instance_version);
    } else {
        printf("instance-version: unavailable (pre-1.1 loader)\n");
    }

    uint32_t layer_count = 0;
    if (gipa(NULL, "vkEnumerateInstanceLayerProperties")) {
        PFN_vkEnumerateInstanceLayerProperties layers =
            (PFN_vkEnumerateInstanceLayerProperties)gipa(NULL, "vkEnumerateInstanceLayerProperties");
        if (layers(&layer_count, NULL) == VK_SUCCESS) printf("instance-layers: %u\n", layer_count);
    }
    uint32_t extension_count = 0;
    PFN_vkEnumerateInstanceExtensionProperties ext =
        (PFN_vkEnumerateInstanceExtensionProperties)gipa(NULL, "vkEnumerateInstanceExtensionProperties");
    if (ext && ext(NULL, &extension_count, NULL) == VK_SUCCESS) {
        printf("instance-extensions: %u\n", extension_count);
    }

    VkApplicationInfo app = {
        .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO,
        .pApplicationName = "vulkan-probe",
        .apiVersion = instance_version ? instance_version : VK_API_VERSION_1_0,
    };
    VkInstanceCreateInfo create = {
        .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO,
        .pApplicationInfo = &app,
    };
    PFN_vkCreateInstance create_instance =
        (PFN_vkCreateInstance)gipa(NULL, "vkCreateInstance");
    VkInstance instance = VK_NULL_HANDLE;
    VkResult result = create_instance(&create, NULL, &instance);
    printf("vkCreateInstance: %d\n", result);
    if (result != VK_SUCCESS) return 0;

    PFN_vkEnumeratePhysicalDevices enumerate =
        (PFN_vkEnumeratePhysicalDevices)gipa(instance, "vkEnumeratePhysicalDevices");
    uint32_t device_count = 0;
    result = enumerate(instance, &device_count, NULL);
    printf("vkEnumeratePhysicalDevices: result %d, devices %u\n", result, device_count);
    if (result == VK_SUCCESS && device_count > 0 && device_count <= 8) {
        VkPhysicalDevice devices[8];
        if (enumerate(instance, &device_count, devices) == VK_SUCCESS) {
            for (uint32_t i = 0; i < device_count; ++i) {
                VkPhysicalDeviceProperties properties;
                PFN_vkGetPhysicalDeviceProperties get_properties =
                    (PFN_vkGetPhysicalDeviceProperties)gipa(instance, "vkGetPhysicalDeviceProperties");
                get_properties(devices[i], &properties);
                printf("device %u: %s, api %u.%u.%u, driver %u\n", i, properties.deviceName,
                       VK_VERSION_MAJOR(properties.apiVersion),
                       VK_VERSION_MINOR(properties.apiVersion),
                       VK_VERSION_PATCH(properties.apiVersion), properties.driverVersion);
            }
        }
    }
    PFN_vkDestroyInstance destroy_instance =
        (PFN_vkDestroyInstance)gipa(instance, "vkDestroyInstance");
    destroy_instance(instance, NULL);
    dlclose(loader);

    probe_hw_get_module();
    probe_vendor_direct();
    probe_vendor_library();
    return 0;
}
